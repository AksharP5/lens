// Runs a Playwright script at a human pace and records it: 2x pictures, where everything was, and
// what was done on purpose. `lens film` carries this file inside its binary and runs it with Node,
// using the Playwright installed beside the script.
//
//   node recorder.ts '{"script":"demo.ts","out":"take/", ...}'

import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { pathToFileURL } from "node:url"
import type { Browser, BrowserContext, BrowserContextOptions, BrowserType, Frame, Locator, Page } from "playwright"

type Options = { script: string; out: string; url?: string; width: number; height: number; phone?: boolean; before?: boolean; browser?: string }
type Box = { x: number; y: number; w: number; h: number }
type Element = Box & { id: string; text?: string; role?: string; size?: number; align?: "center" | "right" }
type Seen = { at: number; elements: Element[] }
type Cue = { at: number; id: string; action: "click" | "type" | "look"; label?: string; holdMs?: number }
type Point = { x: number; y: number }

/** What a demo script's default export is called with. */
export type Demo = {
  page: Page
  context: BrowserContext
  /** Shows `text` with the next thing the script does. */
  caption: (text: string) => void
  /** Points the camera at something without touching it. */
  look: (target: Locator, options?: { holdMs?: number }) => Promise<void>
  /** Runs setup the viewer shouldn't see, then cuts back in. */
  offCamera: <T>(work: () => Promise<T>) => Promise<T>
  /** Whether this is the phone version, for the steps that differ there. */
  phone: boolean
  /** Whether this is the older version of the app, for steps it doesn't have. */
  before: boolean
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(ms, 0)))
const now = () => performance.timeOrigin + performance.now()

/** Subtitle speed, within reason. The planner allows the same. */
const readingMs = (chars: number) => Math.min(500 + chars * 55, 2400)

const OPENING_MS = 1100
const CLOSING_MS = 700
/** How long the effect of an action needs, before what there is to read in it. */
const LINGER_MS = 850
/** How long it needs when the next action is part of it, like picking from the menu that just opened. */
const BRISK_MS = 380
/** The pointer takes this long to get anywhere, and nobody has to wait for it to have left. */
const HEAD_START_MS = 250
/** A finger is seen this long before it touches. */
const REACH_MS = 330
const QUIET_MS = 220
/** A click that opens or closes a tab is seen this long before the cut. */
const LANDING_MS = 420
/** How long to wait for a page that keeps moving, like a playing video, and for one that is loading. */
const RESTLESS_MS = 1200
/** A page that hasn't drawn anything for this long isn't going to. */
const PAINT_MS = 500
const PATIENCE_MS = 5000
const SAMPLE_MS = 100
/** A change that covers more of the page than this is a new page to the viewer. */
const PAGE_SIZED = 0.4
/** Something new without words has to cover this many pixels to be what a viewer should look at. */
const TRIFLE = 2500
const PAGE_ID = "page"

/**
 * Lists what is on screen. This runs in the page, so it can't use anything outside itself.
 * `target` asks for that element's id, and keeps it in every later list.
 */
function survey(target?: globalThis.Element | void) {
  type Memory = { names: WeakMap<globalThis.Element, string>; taken: Map<string, WeakRef<globalThis.Element>>; asked: Set<globalThis.Element> }
  const store = window as unknown as { __lens?: Memory }
  const memory = (store.__lens ??= { names: new WeakMap(), taken: new Map(), asked: new Set() })
  const words = (s: string) => s.replace(/\s+/g, " ").trim()

  const name = (el: globalThis.Element) => {
    const known = memory.names.get(el)
    if (known) return known
    const label =
      el.getAttribute("data-testid") || el.id || el.getAttribute("aria-label") || el.getAttribute("placeholder") ||
      el.getAttribute("name") || words(el.textContent ?? "").slice(0, 32) || el.getAttribute("role") || el.tagName
    const slug = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || el.tagName.toLowerCase()
    // Pages that rebuild themselves get the same names again once the old elements are gone.
    let id = slug
    for (let n = 2; memory.taken.get(id)?.deref()?.isConnected; n++) id = `${slug}-${n}`
    memory.taken.set(id, new WeakRef(el))
    memory.names.set(el, id)
    return id
  }

  const asked = target ? name(target) : undefined
  if (target) memory.asked.add(target)

  const { innerWidth: width, innerHeight: height } = window
  const controls = new Set(["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT", "SUMMARY"])
  const floating = new Set(["dialog", "menu", "listbox", "tooltip", "alertdialog"])
  const elements: Element[] = []
  const range = document.createRange()

  const visit = (el: globalThis.Element, clip: { l: number; t: number; r: number; b: number }) => {
    if (elements.length >= 600) return
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    if (style.display === "none" || style.opacity === "0") return
    const shown = style.visibility === "visible" && box.width > 0 && box.height > 0
    const control = controls.has(el.tagName) || el.getAttribute("role") === "button"
    const role = el.getAttribute("role") ?? ""
    const lifted = floating.has(role) || el.tagName === "DIALOG" ||
      ((style.position === "fixed" || style.position === "absolute") && style.boxShadow !== "none")

    let text = ""
    let area: DOMRect = box
    let align: Element["align"]
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      text = el.type === "password" ? "" : el.value || el.placeholder
      if (style.textAlign === "center") align = "center"
      if (style.textAlign === "right" || style.textAlign === (style.direction === "rtl" ? "start" : "end")) align = "right"
    } else if (el instanceof HTMLSelectElement) {
      text = el.selectedOptions[0]?.text ?? ""
    } else {
      const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && words(n.textContent ?? ""))
      if (own.length) {
        text = words(own.map((n) => n.textContent).join(" "))
        range.setStartBefore(own[0]!)
        range.setEndAfter(own[own.length - 1]!)
        const drawn = range.getBoundingClientRect()
        const before = drawn.left - box.left, after = box.right - drawn.right
        if (!control) area = drawn
        else if (before > 24 && before > after * 0.6) align = before > after * 1.6 ? "right" : "center"
      }
    }

    if (shown && (text || control || lifted || memory.asked.has(el))) {
      const l = Math.max(area.left, clip.l), t = Math.max(area.top, clip.t)
      const r = Math.min(area.right, clip.r), b = Math.min(area.bottom, clip.b)
      if (r - l >= 2 && b - t >= 2) {
        const round = (n: number) => Math.round(n * 10) / 10
        elements.push({
          id: name(el), x: round(l), y: round(t), w: round(r - l), h: round(b - t),
          text: text ? text.slice(0, 160) : undefined,
          size: text ? parseFloat(style.fontSize) || undefined : undefined,
          align,
          role: lifted ? "menu" : el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? "input"
            : control ? "button" : /^H[1-3]$/.test(el.tagName) ? "title" : text ? "label" : undefined,
        })
      }
    }
    const inside = style.overflow === "visible" || !shown ? clip : {
      l: Math.max(clip.l, box.left), t: Math.max(clip.t, box.top),
      r: Math.min(clip.r, box.right), b: Math.min(clip.b, box.bottom),
    }
    // A fixed box escapes its parents' clipping.
    const all = { l: 0, t: 0, r: width, b: height }
    for (const child of (el.shadowRoot ?? el).children) {
      visit(child, style.position === "fixed" && style.overflow === "visible" ? all : inside)
    }
  }
  for (const root of [document.body, document.querySelector("lens-menu")]) if (root) visit(root, { l: 0, t: 0, r: width, b: height })
  return { asked, elements, width, at: performance.timeOrigin + performance.now() }
}

/**
 * The part of the page whose pixels an action changed, for a chart, a canvas or a new color, which `survey`
 * can't see. Takes JPEGs of the page a moment before the action, right before it, and after it. What was already
 * moving doesn't count, and neither does `target`. This runs in the page, which can decode pictures.
 */
async function repainted({ pictures, target, width, height }: { pictures: string[]; target?: Box; width: number; height: number }) {
  const CELL = 4
  const [w, h] = [Math.ceil(width / CELL), Math.ceil(height / CELL)]
  const [early, before, after] = await Promise.all(pictures.map(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }), { resizeWidth: w, resizeHeight: h, resizeQuality: "medium" })
    const context = new OffscreenCanvas(w, h).getContext("2d")!
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, w, h).data
  }))
  const differ = (a: Uint8ClampedArray, b: Uint8ClampedArray, i: number) =>
    Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > 36
  let [left, top, right, bottom, cells] = [w, h, 0, 0, 0]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (!differ(before!, after!, i) || differ(early!, before!, i)) continue
      const [px, py] = [x * CELL, y * CELL]
      if (target && px > target.x - 16 && px < target.x + target.w + 16 && py > target.y - 16 && py < target.y + target.h + 16) continue
      cells++
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1)
    }
  }
  // A blinking caret or a hairline isn't something to look at.
  return cells < 24 ? undefined : { x: left * CELL, y: top * CELL, w: (right - left) * CELL, h: (bottom - top) * CELL }
}

/**
 * Opens a menu for `select` in the page, because the browser leaves the real one to the system, which isn't in
 * the pictures. Says which of its options `wanted` is, or nothing when there is no menu to pick from. This runs
 * in the page.
 */
function openMenu(select: HTMLSelectElement, wanted: unknown) {
  if (select.tagName !== "SELECT" || select.multiple || select.size > 1 || select.disabled || Array.isArray(wanted)) return
  const options = [...select.options]
  const { value, label, index } = (wanted ?? {}) as { value?: string; label?: string; index?: number }
  const picked = options.findIndex((o, i) => typeof wanted === "string" ? o.value === wanted || o.label === wanted
    : (value ?? label ?? index) !== undefined && (value ?? o.value) === o.value && (label ?? o.label) === o.label && (index ?? i) === i)
  if (picked < 0) return

  const box = select.getBoundingClientRect()
  const style = getComputedStyle(select)
  const host = document.createElement("lens-menu")
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(`
    [role=listbox] {
      position: fixed; inset: auto; margin: 0; padding: 4px; box-sizing: border-box; overflow: auto; max-height: 280px;
      background: Canvas; color: CanvasText; border: 1px solid color-mix(in srgb, CanvasText 18%, Canvas); border-radius: 8px;
      box-shadow: 0 10px 30px rgb(0 0 0 / .22); cursor: default;
    }
    [role=option] { padding: 5px 10px; border-radius: 5px; white-space: nowrap; min-height: 1.2em }
    [role=option]:hover { background: #1f6feb; color: #fff }
    [aria-disabled] { opacity: .45 }
  `)
  const list = document.createElement("div")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", "options")
  list.popover = "manual"
  Object.assign(list.style, { font: style.font, colorScheme: style.colorScheme, minWidth: `${box.width}px` })
  options.forEach((o, i) => {
    const row = document.createElement("div")
    row.setAttribute("role", "option")
    row.setAttribute("data-lens-option", String(i))
    if (o.disabled) row.setAttribute("aria-disabled", "true")
    row.textContent = o.label
    list.append(row)
  })
  const root = host.attachShadow({ mode: "open" })
  root.adoptedStyleSheets = [sheet]
  root.append(list)
  document.documentElement.append(host)
  list.showPopover()
  const { width, height } = list.getBoundingClientRect()
  const below = box.bottom + 4 + height <= innerHeight || box.top < height
  list.style.left = `${Math.max(Math.min(box.left, innerWidth - width - 4), 4)}px`
  list.style.top = `${below ? box.bottom + 4 : box.top - 4 - height}px`
  return picked
}

/** "Control+Shift+k" the way people write it. */
const shortcut = (key: string) => key.split(/\+(?=.)/).map((k) =>
  ({ ControlOrMeta: "Ctrl", Control: "Ctrl", Meta: "Cmd", Escape: "Esc" })[k] ?? (k.length === 1 ? k.toUpperCase() : k.replace(/^(Arrow|Key|Digit)(?=.)/, ""))).join(" + ")

/** What an action changed: where, how much there is to read, and the type size of most of it. */
type News = { box: Box; chars: number; size?: number }

/**
 * The part of the page that differs between two lists: what is new, or else what moved up to fill a gap.
 * It goes by what a viewer sees, because some apps rebuild every element to change one word.
 */
function changed(before: Element[], after: Element[]): News | undefined {
  const near = (a: Element, b: Element) => Math.hypot(a.x - b.x, a.y - b.y) <= 4
  const index = (list: Element[]) => Map.groupBy(list, (e) => `${e.role}/${e.text ?? ""}`)
  const was = index(before)
  const twins = (e: Element, there: typeof was) => there.get(`${e.role}/${e.text ?? ""}`) ?? []
  // An icon that turned up while a dialog closed isn't the news. A field to type in is.
  const matter = after.filter((e) => e.text || e.role === "input" || e.w * e.h > TRIFLE)
  const fresh = matter.filter((e) => !twins(e, was).length)
  const parts = fresh.length ? fresh : matter.filter((e) => !twins(e, was).some((o) => near(o, e)))
  const first = parts[0]
  if (!first) return
  let { x, y } = first
  let right = x + first.w, bottom = y + first.h, chars = 0
  const letters = new Map<number, number>()
  for (const p of parts) {
    x = Math.min(x, p.x); y = Math.min(y, p.y)
    right = Math.max(right, p.x + p.w); bottom = Math.max(bottom, p.y + p.h)
    chars += p.text?.length ?? 0
    if (p.text && p.size) letters.set(p.size, (letters.get(p.size) ?? 0) + p.text.length)
  }
  const size = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0]
  return { box: { x, y, w: right - x, h: bottom - y }, chars, size }
}

/** How much there is to read inside a box. */
const lettersIn = (box: Box, elements: Element[]) => elements.reduce((sum, e) => {
  const inside = e.x >= box.x - 2 && e.y >= box.y - 2 && e.x + e.w <= box.x + box.w + 2 && e.y + e.h <= box.y + box.h + 2
  return inside ? sum + (e.text?.length ?? 0) : sum
}, 0)

/** The gap between two boxes, 0 when they touch. */
const apart = (a: Box, b: Box) => Math.hypot(
  Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0),
  Math.max(a.y - b.y - b.h, b.y - a.y - a.h, 0),
)

type Picture = { at: number; file: string; data: string }

/** The browser's picture stream, from whichever tab is on camera. Pictures only arrive when something changes. */
class Footage {
  private readonly dir: string
  private readonly writes: Promise<void>[] = []
  private readonly latest = new Map<Page, Picture>()
  private recent: Picture[] = []
  private count = 0
  private live: Page | undefined
  readonly shots: { at: number; file: string }[] = []
  /** When the last picture came, and when the tab on camera came into view. */
  lastAt = 0
  cutAt = 0

  constructor(dir: string) { this.dir = dir }

  /** Records `page`, in pictures up to `width` by `height` real pixels. */
  async start(page: Page, width: number, height: number) {
    await mkdir(this.dir, { recursive: true })
    const cdp = await page.context().newCDPSession(page)
    cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {})
      const picture = { at: metadata.timestamp ? metadata.timestamp * 1000 : now(), file: `${String(this.count++).padStart(6, "0")}.jpg`, data }
      // A busy browser can send an older picture after a newer one.
      if (picture.at < (this.latest.get(page)?.at ?? 0)) return
      this.writes.push(writeFile(join(this.dir, picture.file), Buffer.from(data, "base64")))
      this.latest.set(page, picture)
      if (this.live === page) this.show(picture)
    })
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: width, maxHeight: height })
  }

  private show(picture: Picture) {
    this.lastAt = picture.at
    const at = Math.max(picture.at, this.cutAt)
    if (this.shots.at(-1)?.at === at) this.shots.pop()
    this.shots.push({ at, file: picture.file })
    this.recent = [...this.recent.filter((p, i, all) => (all[i + 1]?.at ?? Infinity) > picture.at - 8000), picture]
  }

  /** Cuts to `page` at `at`, as it looks by then or as soon as there is something to see. */
  cutTo(page: Page, at: number) {
    this.live = page
    this.cutAt = at
    const picture = this.latest.get(page)
    if (picture) this.show({ ...picture, at: now() })
  }

  /** What was on camera at `at`. */
  pictureAt(at: number): string | undefined { return this.recent.findLast((p) => p.at <= at)?.data }

  finish() { return Promise.all(this.writes) }
}

/** Wall time to take time, with everything off camera removed. */
class Clock {
  readonly rolls: { from: number; to: number; start: number }[] = []

  get rolling() { return this.rolls.at(-1)?.to === Infinity }
  get length() { const last = this.rolls.at(-1); return last ? last.start + last.to - last.from : 0 }

  roll() { this.rolls.push({ start: this.length, from: now(), to: Infinity }) }
  cut() { const last = this.rolls.at(-1); if (last) last.to = Math.min(last.to, now()) }

  /** Keeps what happened on camera. */
  during<T extends { at: number }>(events: T[]): T[] {
    return this.rolls.flatMap(({ from, to, start }) =>
      events.filter((e) => e.at >= from && e.at < to).map((e) => ({ ...e, at: start + e.at - from })))
  }

  /** The same for things that stay true until the next one, so each roll starts with the one before it. */
  place<T extends { at: number }>(states: T[]): T[] {
    const held = this.rolls.flatMap(({ from }) => {
      const before = states.findLast((e) => e.at <= from)
      return before && before.at < from ? [{ ...before, at: from }] : []
    })
    return this.during([...held, ...states].sort((a, b) => a.at - b.at))
  }
}

/** Performs a script's actions the way a person would, and notes what they were. */
class Director {
  /** The tab on camera. */
  private page!: Page
  private readonly tabs = new Map<Page, { ready: Promise<void>; prefix: string }>()
  private readonly insides = new WeakMap<Frame, string>()
  private readonly footage: Footage
  private readonly size: { width: number; height: number }
  private readonly touch: boolean
  private readonly script: string
  /** Which of the script's actions is about to begin. */
  private step: string | undefined
  private readonly requests = new Map<unknown, number>()
  private readonly regions: (Element & { from: number; to: number })[] = []
  private pointer: Point
  private down = false
  private label: string | undefined
  private count = 0
  private sampling = true
  /** What was last shown, and how long it needs. */
  private owed: { from: number; long: number; box?: Box } = { from: 0, long: 0 }
  readonly clock = new Clock()
  readonly seen: Seen[] = []
  readonly cues: Cue[] = []
  readonly steps: { at: number; name: string }[] = []
  readonly path: (Point & { at: number })[] = []

  constructor(page: Page, footage: Footage, size: { width: number; height: number }, touch: boolean, script: string) {
    this.touch = touch
    this.script = script
    this.footage = footage
    this.size = size
    this.pointer = { x: size.width * 0.8, y: size.height * 0.88 }
    const context = page.context()
    context.on("request", (r) => { if (["document", "xhr", "fetch", "script", "stylesheet"].includes(r.resourceType())) this.requests.set(r, now()) })
    context.on("requestfinished", (r) => this.requests.delete(r))
    context.on("requestfailed", (r) => this.requests.delete(r))
    context.on("page", (tab) => { this.enter(tab).catch(() => {}) }) // It may close before it opens.
  }

  /** Puts `page` on camera. The first time, it starts recording it and takes over its mouse and keyboard. */
  async enter(page: Page) {
    let tab = this.tabs.get(page)
    if (!tab) {
      const { width, height } = this.size
      const density = this.touch ? 3 : 2
      // A window that asks for its own size would change the size of the picture.
      const sized = page.viewportSize()?.width === width ? Promise.resolve() : page.setViewportSize({ width, height })
      tab = { ready: sized.then(() => this.footage.start(page, width * density, height * density)), prefix: this.tabs.size ? `tab-${this.tabs.size + 1}/` : "" }
      this.tabs.set(page, tab)
      this.wire(page)
      page.on("close", () => {
        this.tabs.delete(page)
        const back = [...this.tabs.keys()].at(-1)
        if (this.page === page && back) this.cutTo(back)
      })
    }
    await tab.ready
    if (this.page !== page && !page.isClosed()) this.cutTo(page)
  }

  private cutTo(page: Page) {
    this.page = page
    this.footage.cutTo(page, Math.max(now(), (this.cues.at(-1)?.at ?? 0) + LANDING_MS))
  }

  caption = (text: string) => { this.label = text.normalize() }

  look = async (target: Locator, { holdMs }: { holdMs?: number } = {}) => {
    this.step = this.here()
    await this.begin()
    const { id, chars } = await this.find(target)
    this.cue("look", id, holdMs)
    this.owe(holdMs ?? readingMs(chars) + 900)
  }

  offCamera = async <T>(work: () => Promise<T>): Promise<T> => {
    const back = this.clock.rolling
    if (back) await this.rest()
    this.clock.cut()
    const paced = this.paced
    this.paced = false
    try { return await work() } finally {
      this.paced = paced
      if (back) { await this.settle(); this.clock.roll() }
    }
  }

  private paced = true

  /** Sees what is on screen now and again, until `finish`. */
  async sample() {
    while (this.sampling) {
      await this.see().catch(() => {}) // The page is navigating; the next look will do.
      await sleep(SAMPLE_MS)
    }
  }

  async finish() {
    await this.begin()
    await this.rest()
    await sleep(CLOSING_MS)
    this.clock.cut()
    this.sampling = false
  }

  /** Starts filming at the first thing worth seeing, so loading isn't in the clip. */
  private async begin() {
    if (this.clock.rolls.length) return
    await this.settle()
    if (!this.touch) await this.point(this.pointer)
    this.clock.roll()
    await sleep(OPENING_MS)
  }

  /** Gives the viewer `long` from now, before anything else happens. `box` is where they are looking. */
  private owe(long: number, box?: Box) { this.owed = { from: now(), long, box } }

  /** Waits until the last thing shown has been taken in, which is sooner when `next` is part of it. */
  private async rest(next?: Box) {
    const { from, long, box } = this.owed
    const part = next && box && apart(next, box) < 40
    await sleep(from + (part ? Math.min(long, BRISK_MS) : next ? long - HEAD_START_MS : long) - now())
    if (this.step) this.steps.push({ at: now(), name: this.step })
    this.step = undefined
  }

  /** The line and column of the script that is running. Only works before the first `await` of what it called. */
  private here() {
    return new Error().stack?.split("\n").find((line) => line.includes(this.script))?.match(/:(\d+:\d+)\)?$/)?.[1]
  }

  private async see(): Promise<Element[]> {
    const { page } = this
    const prefix = this.tabs.get(page)?.prefix ?? ""
    const [main, ...inside] = await Promise.all([page.evaluate(survey), ...page.frames().slice(1, 13).map((f) => this.seeInside(f))])
    const elements = [...main!.elements, ...inside.flatMap((found) => found?.elements ?? [])]
      .map((e) => ({ ...e, id: prefix + e.id }))
    if (page === this.page) this.seen.push({ at: Math.max(main!.at, this.footage.cutAt), elements })
    return elements
  }

  /** What is on screen in an iframe, in the page's own coordinates. */
  private async seeInside(frame: Frame, target?: Locator): Promise<{ asked?: string; at: number; elements: Element[] } | undefined> {
    const holder = await frame.frameElement().catch(() => undefined)
    const outer = await holder?.boundingBox().catch(() => undefined)
    const inner = await holder?.evaluate((el) => {
      const { offsetWidth, clientLeft, clientTop, clientWidth, clientHeight } = el as HTMLElement
      return { offsetWidth, clientLeft, clientTop, clientWidth, clientHeight }
    }).catch(() => undefined)
    if (!outer || !inner) return
    // Without the border, and as large as the page around it draws it.
    const scale = outer.width / (inner.offsetWidth || 1)
    const box = { x: outer.x + inner.clientLeft * scale, y: outer.y + inner.clientTop * scale, width: inner.clientWidth * scale, height: inner.clientHeight * scale }
    const { width, height } = this.size
    if (box.width < 80 || box.height < 30 || box.x >= width || box.y >= height || box.x + box.width <= 0 || box.y + box.height <= 0) return
    const found = await (target ? target.evaluate(survey) : frame.evaluate(survey)).catch(() => undefined)
    if (!found) return
    const name = this.insides.get(frame) ?? `frame-${++this.count}/`
    this.insides.set(frame, name)
    const k = box.width / found.width
    const elements = found.elements.flatMap((e) => {
      const [l, t] = [Math.max(box.x + e.x * k, 0), Math.max(box.y + e.y * k, 0)]
      const [r, b] = [Math.min(box.x + (e.x + e.w) * k, width), Math.min(box.y + (e.y + e.h) * k, height)]
      return r - l < 2 || b - t < 2 ? [] : [{ ...e, id: name + e.id, x: l, y: t, w: r - l, h: b - t, size: e.size && e.size * k }]
    })
    return { asked: found.asked && name + found.asked, at: found.at, elements }
  }

  /** Waits for the page to stop moving, and for whatever it began to load after `since`. */
  private async settle(since = 0) {
    const start = now()
    // On a slow computer the page can take a while to draw what was just done.
    const drawn = this.page.evaluate(() => new Promise<unknown>((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await Promise.race([drawn.catch(() => {}), sleep(PAINT_MS)])
    const ready = now()
    while (now() - start < PATIENCE_MS) {
      const quiet = now() - Math.max(this.footage.lastAt, ready)
      const loading = [...this.requests.values()].some((at) => at >= since)
      if (!loading && (quiet >= QUIET_MS || now() - start > RESTLESS_MS)) return
      await sleep(30)
    }
    this.requests.clear() // Whatever is still open is a stream.
  }

  private cue(action: Cue["action"], id: string, holdMs?: number) {
    const at = now()
    const last = this.regions.at(-1)
    if (last && last.id !== id) last.to = Math.min(last.to, at)
    this.cues.push({ at, id, action, label: this.label, holdMs })
    this.label = undefined
  }

  /** Shows a shortcut's keys when the script has no caption for it, or things would happen for no visible reason. */
  private name(key: string) {
    if (/.\+./.test(key) && !/^Shift\+.$/.test(key)) this.label ??= shortcut(key)
  }

  /** Marks part of the picture that isn't an element, for as long as it matters. */
  private region(id: string, box: Box, from: number, size?: number): string {
    this.regions.push({ id, ...box, size, from, to: Infinity })
    return id
  }

  /** Brings `target` into view and says where it is. */
  private async find(target: Locator): Promise<{ id: string; box: Box; chars: number }> {
    await target.waitFor({ state: "visible" })
    const inView = () => target.evaluate((el) => {
      const r = el.getBoundingClientRect()
      let [left, top, right, bottom] = [Math.max(r.left, 0), Math.max(r.top, 0), Math.min(r.right, innerWidth), Math.min(r.bottom, innerHeight)]
      let [wide, tall] = [Math.min(r.width, innerWidth), Math.min(r.height, innerHeight)]
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
        if (getComputedStyle(up).overflow === "visible") continue
        const c = up.getBoundingClientRect()
        ;[left, top, right, bottom] = [Math.max(left, c.left), Math.max(top, c.top), Math.min(right, c.right), Math.min(bottom, c.bottom)]
        ;[wide, tall] = [Math.min(wide, c.width), Math.min(tall, c.height)]
      }
      // What fits should show whole. What can't fit is fine as it is, and scrolling it would shift the app.
      const enough = r.width <= wide && r.height <= tall ? 0.97 : 0.5
      return Math.max(right - left, 0) * Math.max(bottom - top, 0) >= wide * tall * enough
    })
    if (!await inView()) {
      await this.rest()
      await target.evaluate((el) => el.scrollIntoView({ block: el.getBoundingClientRect().height > innerHeight ? "start" : "center", inline: "nearest", behavior: "smooth" }))
      await sleep(120)
      await this.settle()
      this.owe(0)
    }
    const found = await target.boundingBox()
    if (!found) throw new Error(`${target} has no box on screen`)
    const box = { x: found.x, y: found.y, w: found.width, h: found.height }
    await this.rest(box)
    const prefix = this.tabs.get(this.page)?.prefix ?? ""
    const handle = await target.elementHandle()
    const frame = await handle?.ownerFrame()
    const asked = frame && frame !== this.page.mainFrame() ? (await this.seeInside(frame, target))?.asked : (await target.evaluate(survey)).asked
    const elements = await this.see()
    if (asked && elements.some((e) => e.id === prefix + asked)) return { id: prefix + asked, box, chars: lettersIn(box, elements) }
    return { id: this.region(`target-${++this.count}`, box, now()), box, chars: 0 }
  }

  /** Moves the pointer along a slight arc, fast in the middle, in about the time a hand takes. */
  async glide(to: Point, across = 40, held = false) {
    const from = this.pointer
    // A finger that isn't touching isn't seen, so it has no way to go.
    if (this.touch && !held) {
      this.path.push({ at: now() - 1, ...from })
      await this.point(to)
      return sleep(REACH_MS)
    }
    const [dx, dy] = [to.x - from.x, to.y - from.y]
    const far = Math.hypot(dx, dy)
    if (far >= 1) {
      const long = Math.min(300 + 130 * Math.log2(far / Math.max(across, 12) + 1), 950)
      const bend = Math.min(far * 0.07, 36) * (dx > 0 ? -1 : 1)
      const start = now()
      for (let u = 0; u < 1;) {
        u = Math.min((now() - start) / long, 1)
        const eased = u * u * u * (u * (u * 6 - 15) + 10)
        const side = Math.sin(Math.PI * eased) * bend
        await this.point({ x: from.x + dx * eased - (dy / far) * side, y: from.y + dy * eased + (dx / far) * side })
        if (u < 1) await sleep(12)
      }
    }
  }

  private async point(to: Point) {
    this.pointer = to
    await this.originals.move.call(this.page.mouse, to.x, to.y)
    this.path.push({ at: now(), ...to })
  }

  /** Does something to `target`, then shows what came of it. */
  private async act(action: Cue["action"], target: Locator, work: () => Promise<unknown>, position?: Point) {
    await this.begin()
    const { id, box, chars } = await this.find(target)
    const at = position ? { x: box.x + position.x, y: box.y + position.y } : { x: box.x + box.w / 2, y: box.y + box.h / 2 }
    // Aim near the start of something wide, where its words are.
    if (!position && action === "type") at.x = box.x + Math.min(box.w / 2, 120)
    await this.glide(at, Math.min(box.w, box.h))
    await sleep(110)
    // Pointing at something is a way to say "read this".
    return this.follow(action, id, box, work, action === "look" ? readingMs(chars) : 0)
  }

  /** Cues `id`, which is at `box`, does `work`, and if something else on the page changed, cues that too. */
  private async follow(action: Cue["action"], id: string, box: Box | undefined, work: () => Promise<unknown>, holdMs = 0) {
    const before = await this.see().catch(() => [])
    this.cue(action, id)
    const start = now()
    const { page } = this
    const result = await work()
    // A finger lifts off, and leaves nothing hovered.
    if (this.touch) await this.originals.move.call(this.page.mouse, -1, -1)
    await this.settle(start)
    const after = await this.see().catch(() => before)
    const drop = (list: Element[]) => list.filter((e) => e.id !== id)
    const moved = page !== this.page
    const news = changed(drop(before), drop(after)) ?? await this.repainted(start, box, after)
    if (!news) {
      this.owe(Math.max(LINGER_MS + holdMs - (now() - start), QUIET_MS), after.find((e) => e.id === id))
      return result
    }
    // Let the click land before attention moves on.
    await sleep(Math.max(500 - (now() - start), 0))
    const { width, height } = this.size
    const all = moved || news.box.w * news.box.h > width * height * PAGE_SIZED
    if (id === PAGE_ID) {
      // A key isn't anywhere on the page, so the place to watch was where it did something.
      const cue = this.cues.at(-1)!
      if (!all) cue.id = this.region(`change-${++this.count}`, news.box, cue.at, news.size)
      this.owe(LINGER_MS + Math.max(holdMs, readingMs(Math.min(news.chars, 16))) - (now() - start), all ? undefined : news.box)
      return result
    }
    const label = this.label
    this.label = undefined
    this.cue("look", all ? PAGE_ID : this.region(`change-${++this.count}`, news.box, now(), news.size))
    this.label = label
    // A change beside the target is already in view; one elsewhere takes the eye and the camera a moment to reach.
    const target = after.find((e) => e.id === id) ?? before.find((e) => e.id === id)
    const beside = target && !all && apart(target, news.box) < 90
    this.owe(LINGER_MS + Math.max(holdMs, beside ? 250 : readingMs(Math.min(news.chars, 16))), all ? undefined : news.box)
    return result
  }

  /** What an action at `start` changed that isn't text or a control. */
  private async repainted(start: number, target: Box | undefined, elements: Element[]): Promise<News | undefined> {
    const [early, before, after] = [start - 350, start, Infinity].map((at) => this.footage.pictureAt(at))
    if (!before || !after || before === after) return
    const box = await this.page.evaluate(repainted, { pictures: [early ?? before, before, after], target, ...this.size }).catch(() => undefined)
    return box && { box, chars: lettersIn(box, elements) }
  }

  /** Drags a slider's handle to a value, with the pointer on it. */
  private async slide(raw: (...rest: any[]) => Promise<unknown>, target: Locator, [value, options]: any[]) {
    await this.begin()
    const { box } = await this.find(target)
    const { from, min, max, step } = await target.evaluate((el: HTMLInputElement) => ({
      from: el.valueAsNumber, min: Number(el.min || 0), max: Number(el.max || 100), step: el.step === "any" ? 0 : Number(el.step || 1),
    }))
    const handle = (v: number) => ({ x: box.w * Math.min(Math.max((v - min) / (max - min || 1), 0), 1), y: box.h / 2 })
    const to = Number(value)
    return this.act("click", target, async () => {
      const start = now()
      for (let u = 0; u < 1;) {
        u = Math.min((now() - start) / 750, 1)
        const near = from + (to - from) * u * u * (3 - 2 * u)
        const { x, y } = handle(near)
        await this.point({ x: box.x + x, y: box.y + y })
        // Only values the slider can hold; the last one is exactly what the script asked for.
        await raw(u < 1 ? String(step ? Number((min + Math.round((near - min) / step) * step).toFixed(6)) : near) : value, options)
        await sleep(16)
      }
    }, handle(from))
  }

  /** Types into whatever has focus, quickly but visibly. */
  private async keys(text: string) {
    const each = Math.min(62, 2400 / Math.max(text.length, 1))
    let i = 0
    for (const letter of text) {
      await this.originals.type.call(this.page.keyboard, letter)
      // Uneven like a hand, and the same every time.
      await sleep(each * (letter === " " ? 1.5 : 0.7 + ((i++ * 7) % 5) * 0.12))
    }
  }

  private readonly originals: { move: Page["mouse"]["move"]; type: Page["keyboard"]["type"] } = {
    move: () => Promise.resolve(), type: () => Promise.resolve(),
  }

  /**
   * Takes over the page's actions. Every locator and page method goes through its frame, so
   * these few cover them all. Each still ends in Playwright's own action, with its own checks.
   */
  direct() {
    const frames: Record<string, (this: Frame, selector: string, ...rest: any[]) => Promise<unknown>> = Object.getPrototypeOf(this.page.mainFrame())
    const wrap = (name: string, paced: (raw: (...rest: any[]) => Promise<unknown>, target: Locator, rest: any[], frame: Frame) => Promise<unknown>) => {
      const original = frames[name]
      if (!original) throw new Error(`this Playwright has no ${name} action`)
      const director = this
      frames[name] = function (selector, ...rest) {
        const raw = (...args: any[]) => original.call(this, selector, ...args)
        const called = new Error().stack
        const options = rest.at(-1)
        const all = this.locator(selector)
        // Actions that Lens itself makes, or off camera, run as they are.
        const done = !director.paced ? raw(...rest) : director.quietly(async () => {
          await director.enter(this.page())
          return paced(raw, options?.strict ? all : all.first(), rest, this)
        })
        return done.catch((e: Error) => {
          e.stack += `\n${called}` // The wrapping hides which line of the script this was.
          e.message = e.message.replace(/^[\w.]+(?=: )/, name) // Lens may have failed at something the script never asked for.
          throw e
        })
      }
    }

    for (const name of ["click", "dblclick", "tap"]) {
      wrap(name, (raw, target, rest) => this.act("click", target, () => raw(...rest), rest[0]?.position))
    }
    for (const name of ["check", "uncheck"]) {
      wrap(name, (raw, target, rest) => this.act("click", target, () => raw(...rest)))
    }
    wrap("selectOption", async (raw, target, rest, frame) => {
      let option: number | undefined
      await this.act("click", target, async () => { option = await target.evaluate(openMenu, rest[0]).catch(() => undefined) })
      if (option === undefined) return raw(...rest)
      return this.act("click", frame.locator(`[data-lens-option="${option}"]`), async () => {
        await sleep(160) // The click is on the option, so it has to be seen there.
        await frame.evaluate(() => document.querySelector("lens-menu")?.remove())
        return raw(...rest)
      })
    })
    wrap("hover", (raw, target, rest) => this.act("look", target, () => raw(...rest), rest[0]?.position))
    wrap("press", (raw, target, rest) => {
      this.name(rest[0])
      return this.act("type", target, () => raw(...rest))
    })
    wrap("type", (_raw, target, [text]) => this.act("type", target, async () => { await target.focus(); await this.keys(text) }))
    wrap("fill", async (raw, target, rest) => await target.getAttribute("type") === "range" ? this.slide(raw, target, rest) : this.act("type", target, async () => {
      const [text, options] = rest as [string, object?]
      const typed = await target.evaluate((el) =>
        el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable ||
        (el instanceof HTMLInputElement && ["text", "search", "email", "password", "url", "tel", "number"].includes(el.type)))
      if (typed && text) {
        await target.click()
        await raw("", options)
        await this.keys(text)
        const got = await target.evaluate((el) => "value" in el ? el.value : (el as HTMLElement).innerText)
        if (got === text) return
      }
      return raw(...rest)
    }))
    wrap("dragAndDrop", async (_raw, target, [to, options], frame) => {
      await this.begin()
      const goal = await this.find(frame.locator(to).first())
      const { box } = await this.find(target)
      const at = (b: Box, p?: Point) => p ? { x: b.x + p.x, y: b.y + p.y } : { x: b.x + b.w / 2, y: b.y + b.h / 2 }
      const [start, end] = [at(box, options?.sourcePosition), at(goal.box, options?.targetPosition)]
      await this.glide(start, Math.min(box.w, box.h))
      await sleep(110)
      // One shot takes in both ends, so nobody misses the drop.
      const [x, y] = [Math.min(start.x, end.x) - 70, Math.min(start.y, end.y) - 40]
      const drag = this.region(`drag-${++this.count}`, { x, y, w: Math.max(start.x, end.x) + 70 - x, h: Math.max(start.y, end.y) + 40 - y }, now())
      return this.follow("click", drag, undefined, async () => {
        const { mouse } = this.page
        await mouse.down()
        await sleep(120)
        await this.glide(end, 40, true)
        await sleep(120)
        await mouse.up()
      })
    })
  }

  /** Takes over a page's own mouse and keyboard. */
  private wire(page: Page) {
    const { mouse, keyboard } = page
    this.originals.move = mouse.move
    this.originals.type = keyboard.type
    const { down, up, wheel, click } = mouse
    const { press } = keyboard
    for (const name of ["goto", "reload", "goBack", "goForward"] as const) {
      const go: (...rest: any[]) => Promise<any> = page[name]
      page[name] = async (...rest: any[]) => {
        if (!this.paced || !this.clock.rolling) return go.apply(page, rest)
        this.step = this.here()
        await this.enter(page)
        const response = await this.offCamera(() => go.apply(page, rest))
        this.cue("look", PAGE_ID)
        this.owe(LINGER_MS + readingMs(16))
        return response
      }
    }
    mouse.move = async (x, y, options) => {
      if (!this.paced) return this.originals.move.call(mouse, x, y, options)
      await this.quietly(async () => {
        await this.enter(page)
        await this.begin()
        // With the button down the script is drawing, and its path is the point.
        if (this.down && !options?.steps) return this.point({ x, y })
        if (!this.down) await this.rest({ x, y, w: 0, h: 0 })
        await this.glide({ x, y }, 40, this.down)
      })
    }
    mouse.down = async (options) => {
      this.down = true
      if (this.paced) {
        const { x, y } = this.pointer
        await this.enter(page)
        await this.begin()
        this.cue("click", this.region(`target-${++this.count}`, { x: x - 60, y: y - 40, w: 120, h: 80 }, now()))
      }
      return down.call(mouse, options)
    }
    mouse.up = async (options) => { this.down = false; return up.call(mouse, options) }
    mouse.click = async (x, y, options) => {
      if (!this.paced) return click.call(mouse, x, y, options)
      await this.quietly(async () => {
        await this.enter(page)
        await this.begin()
        const box = { x: x - 60, y: y - 40, w: 120, h: 80 }
        await this.rest(box)
        await this.glide({ x, y })
        await this.follow("click", this.region(`target-${++this.count}`, box, now()), { x, y, w: 0, h: 0 }, () => click.call(mouse, x, y, options))
      })
    }
    mouse.wheel = async (dx, dy) => {
      if (!this.paced) return wheel.call(mouse, dx, dy)
      this.step = this.here()
      await this.enter(page)
      await this.begin()
      await this.rest()
      const steps = Math.max(8, Math.min(48, Math.round(Math.hypot(dx, dy) / 24)))
      let done = 0
      for (let i = 1; i <= steps; i++) {
        const u = i / steps
        const eased = u * u * (3 - 2 * u)
        await wheel.call(mouse, dx * (eased - done), dy * (eased - done))
        done = eased
        await sleep(16)
      }
      await this.settle()
    }
    const focused = async () => await this.find(page.locator(":focus").first()).catch(() => undefined) ?? { id: PAGE_ID, box: undefined }
    keyboard.press = async (key, options) => {
      if (!this.paced) return press.call(keyboard, key, options)
      await this.quietly(async () => {
        await this.enter(page)
        await this.begin()
        await this.rest()
        this.name(key)
        await this.follow("look", PAGE_ID, undefined, () => press.call(keyboard, key, options))
      })
    }
    keyboard.type = async (text, options) => {
      if (!this.paced) return this.originals.type.call(keyboard, text, options)
      await this.quietly(async () => {
        await this.enter(page)
        await this.begin()
        const { id, box } = await focused()
        await this.follow("type", id, box, () => this.keys(text))
      })
    }
  }

  /** Runs `work` with the actions it makes itself left alone. */
  private async quietly<T>(work: () => Promise<T>): Promise<T> {
    const paced = this.paced
    if (paced) this.step = this.here()
    this.paced = false
    try { return await work() } finally { this.paced = paced }
  }

  /** The take, as docs/take.md describes it. */
  take(video: string, pictures: number[]) {
    const { width, height } = this.size
    const ms = (n: number) => Math.max(0, Math.round(n))
    const scene: Element = { id: PAGE_ID, x: 0, y: 0, w: width, h: height }
    // Regions come and go between looks at the page, so they get frames of their own.
    const edges = this.regions.flatMap(({ from, to }) => [from, to]).filter(Number.isFinite)
    const seen = [...this.seen, ...edges.map((at) => ({ at, elements: this.seen.findLast((s) => s.at <= at)?.elements ?? [] }))].sort((a, b) => a.at - b.at)
    const whole = seen.map(({ at, elements }) => ({
      at,
      // Behind the words they hold, so the planner can tell which of them matter most.
      elements: [scene, ...this.regions.filter((r) => r.from <= at && at < r.to).map(({ from: _f, to: _t, ...e }) => e), ...elements.filter((e) => e.id !== PAGE_ID)],
    }))
    const frames: { tMs: number; elements: Element[] }[] = []
    let last = ""
    for (const { at, elements } of this.clock.place(whole)) {
      const text = JSON.stringify(elements)
      if (text === last) continue
      last = text
      const tMs = ms(at)
      if (frames.at(-1)?.tMs === tMs) frames.pop()
      frames.push({ tMs, elements })
    }
    if (frames[0]) frames[0].tMs = 0
    const durationMs = ms(this.clock.length)
    return {
      version: 1, width, height, durationMs, pointer: this.touch ? "touch" : undefined, video, pictures: pictures.map(ms), frames,
      steps: this.clock.during(this.steps).map(({ at, name }) => ({ tMs: ms(at), name })),
      cues: this.clock.during(this.cues).map(({ at, ...c }) => ({ tMs: ms(at), ...c, holdMs: c.holdMs === undefined ? undefined : ms(c.holdMs) })),
      cursor: this.clock.place(this.path).map(({ at, x, y }) => ({ tMs: ms(at), x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 })),
    }
  }
}

/** A character Lens has no letter for: any that isn't in `tools/bake-font`. */
const FOREIGN = "[^\\x20-\\x7E\\xA0-\\u024F\\u0370-\\u052F\\u1E00-\\u1EFF‐‑–—‘’‚“”„†•…‰‹›←↑→↓↔↗↩⌘⌥⌃⇧⎋⌫⏎✓✗×€₹₽₴₺₩₿№™−≈≠≤≥∞]"
/** Runs of them, with the spaces inside, and the keycap emoji, which begin with a digit. */
const PIECES = new RegExp(`[\\d#*]\\uFE0F?\\u20E3|${FOREIGN}+(?: +${FOREIGN}+)*`, "gu")
/** Letters that run from right to left, which can't be laid out a piece at a time. */
const LEFTWARD = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u

/** Has the browser draw the parts of `labels` that Lens can't, and says which picture is which. */
async function draw(browser: Browser, labels: string[], out: string, locale?: string): Promise<Record<string, string> | undefined> {
  const pieces = [...new Set(labels.flatMap((label) => LEFTWARD.test(label) ? [label] : label.match(PIECES) ?? []))]
  if (!pieces.length) return
  const page = await browser.newPage({ locale })
  const drawn = await page.evaluate(({ pieces, leftward }) => pieces.map((text) => {
    const em = 128
    const canvas = document.createElement("canvas")
    const c = canvas.getContext("2d")!
    const font = `600 ${em}px Inter, system-ui, sans-serif`
    c.font = font
    canvas.width = Math.max(1, Math.ceil(c.measureText(text).width))
    canvas.height = em * 2
    c.font = font
    c.direction = new RegExp(leftward, "u").test(/\p{L}/u.exec(text)?.[0] ?? "") ? "rtl" : "ltr"
    c.textAlign = "left"
    c.fillText(text, 0, em * 1.36)
    return canvas.toDataURL("image/png").split(",")[1]!
  }), { pieces, leftward: LEFTWARD.source })
  return Object.fromEntries(await Promise.all(drawn.map(async (data, i) => {
    const file = `drawing-${i}.png`
    await writeFile(join(out, file), Buffer.from(data, "base64"))
    return [pieces[i], file]
  })))
}

/** Playwright from the script's project, whichever package it comes in. */
function playwright(script: string): { chromium: BrowserType; devices: Record<string, { userAgent: string }> } {
  const require = createRequire(script)
  for (const name of ["playwright", "playwright-core", "@playwright/test"]) {
    try { return require(name) } catch (e) { if ((e as { code?: string }).code !== "MODULE_NOT_FOUND") throw e }
  }
  throw new Error("Playwright isn't installed beside the script. Run: npm install -D playwright && npx playwright install chromium")
}

/** Playwright's own Chromium, or else one that is already on this computer. */
async function launch(chromium: BrowserType, density: number, chosen?: string) {
  // The picture stream ignores the page's pixel ratio, but not the screen's.
  const args = [`--force-device-scale-factor=${density}`, "--hide-scrollbars"]
  if (chosen) return chromium.launch({ executablePath: chosen, args })
  if (existsSync(chromium.executablePath())) return chromium.launch({ channel: "chromium", args })
  const names = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge-stable"]
  const places = (process.env.PATH ?? "").split(delimiter).flatMap((dir) => names.map((name) => join(dir, name)))
  const found = [...places, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(existsSync)
  if (!found) throw new Error("no browser to film. Run: npx playwright install chromium")
  return chromium.launch({ executablePath: found, args })
}

/** Loads the script. Node only says where a mistake in a .js file's grammar is when it is asked to check the file. */
async function load(file: string): Promise<{ default?: (demo: Demo) => Promise<void>; use?: BrowserContextOptions }> {
  return import(pathToFileURL(file).href).catch((e: unknown) => {
    if (!(e instanceof SyntaxError)) throw e
    const reports = [e.stack ?? "", spawnSync(process.execPath, ["--check", file], { encoding: "utf8" }).stderr]
    const [found] = reports.map((r) => r.split(/\n+ {4}at /)[0]!).filter((r) => r.includes(`${file}:`))
    throw found ? new Error(found) : e
  })
}

async function record({ script, out, url, width, height, phone = false, before = false, browser: chosen }: Options) {
  Error.stackTraceLimit = 40 // The script's own line is under Playwright's.
  const file = resolve(script)
  if (!existsSync(file)) throw new Error(`${script} doesn't exist`)
  const { chromium, devices } = playwright(file)
  const demo = await load(file)
  if (typeof demo.default !== "function") throw new Error(`${script} needs a default export: export default async ({ page }) => { ... }`)

  // A phone's window is small, and a close-up of it still has to be sharp.
  const density = phone ? 3 : 2
  const browser = await launch(chromium, density, chosen)
  try {
    const size = { width, height }
    // Not `isMobile`: it lays out a page that has no viewport tag 980 pixels wide, and shrinks it.
    const mobile = phone ? { hasTouch: true, userAgent: devices["Pixel 7"]?.userAgent } : {}
    const context = await browser.newContext({ baseURL: url, ...mobile, ...demo.use, viewport: size, deviceScaleFactor: density })
    const page = await context.newPage()
    const footage = new Footage(join(out, "frames"))
    const director = new Director(page, footage, size, phone, pathToFileURL(file).href)
    await director.enter(page)
    director.direct()
    const sampling = director.sample()
    if (url) await page.goto(url)
    const { caption, look, offCamera } = director
    await demo.default({ page, context, caption, look, offCamera, phone, before })
    if (context.pages().every((p) => p.url() === "about:blank") && !await page.evaluate(() => document.body.hasChildNodes()).catch(() => true)) {
      throw new Error(`${script} didn't open a page. Start it with page.goto, or use --url`)
    }
    await director.finish()
    await sampling
    await footage.finish()

    const { clock } = director
    const shots = clock.place(footage.shots)
    if (!shots.length) throw new Error("the browser sent no pictures")
    shots[0]!.at = 0
    const lines = shots.map((s, i) => {
      const long = (shots[i + 1]?.at ?? clock.length) - s.at
      return `file frames/${s.file}\nduration ${(Math.max(long, 0) / 1000).toFixed(6)}`
    })
    await writeFile(join(out, "footage.ffconcat"), `ffconcat version 1.0\n${lines.join("\n")}\nfile frames/${shots.at(-1)?.file}\n`)
    const take = director.take("footage.ffconcat", shots.map((s) => s.at))
    const drawings = await draw(browser, take.cues.flatMap((c) => c.label ?? []), out, demo.use?.locale)
    await writeFile(join(out, "take.json"), JSON.stringify({ ...take, drawings }))
  } finally {
    await browser.close()
  }
}

if (process.argv[2]) {
  const options: Options = JSON.parse(process.argv[2])
  const code = await record(options).then(() => 0, (e: unknown) => {
    if (!(e instanceof Error)) throw e
    // Playwright's message says what it was waiting for; the script's own line says where.
    const file = resolve(options.script)
    const at = e.stack?.split("\n").find((line) => line.includes(`${file}:`) || line.includes(pathToFileURL(file).href))
    const line = at && /:(\d+):\d+\)?$/.exec(at)?.[1]
    console.error(line ? `${options.script}:${line}: ${e.message}` : e.message)
    return 1
  })
  // The page sampler may still be waiting on a page that is gone.
  process.exit(code)
}
