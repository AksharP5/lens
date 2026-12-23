// Runs a Playwright script at a human pace and records it: 2x pictures, where everything was, and
// what was done on purpose. `lens film` carries this file inside its binary and runs it with Node,
// using the Playwright installed beside the script.
//
//   node recorder.ts '{"script":"demo.ts","out":"take/", ...}'

import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { pathToFileURL } from "node:url"
import type { BrowserContext, BrowserContextOptions, BrowserType, CDPSession, Frame, Locator, Page } from "playwright"

type Options = { script: string; out: string; url?: string; width: number; height: number; phone?: boolean; browser?: string }
type Box = { x: number; y: number; w: number; h: number }
type Element = Box & { id: string; text?: string; role?: string; size?: number }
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
/** How long to wait for a page that keeps moving, like a playing video, and for one that is loading. */
const RESTLESS_MS = 1200
const PATIENCE_MS = 5000
const SAMPLE_MS = 100
/** A change that covers more of the page than this is a new page to the viewer. */
const PAGE_SIZED = 0.4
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
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      text = el.type === "password" ? "" : el.value || el.placeholder
    } else if (el instanceof HTMLSelectElement) {
      text = el.selectedOptions[0]?.text ?? ""
    } else {
      const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && words(n.textContent ?? ""))
      if (own.length) {
        text = words(own.map((n) => n.textContent).join(" "))
        range.setStartBefore(own[0]!)
        range.setEndAfter(own[own.length - 1]!)
        if (!control) area = range.getBoundingClientRect()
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
  if (document.body) visit(document.body, { l: 0, t: 0, r: width, b: height })
  return { asked, elements, at: performance.timeOrigin + performance.now() }
}

/**
 * The part of the page that differs between two lists: what is new, or else what moved up to fill a gap.
 * It goes by what a viewer sees, because some apps rebuild every element to change one word.
 */
function changed(before: Element[], after: Element[]): { box: Box; chars: number } | undefined {
  const near = (a: Element, b: Element) => Math.hypot(a.x - b.x, a.y - b.y) <= 4
  const index = (list: Element[]) => Map.groupBy(list, (e) => `${e.role}/${e.text ?? ""}`)
  const was = index(before)
  const twins = (e: Element, there: typeof was) => there.get(`${e.role}/${e.text ?? ""}`) ?? []
  const fresh = after.filter((e) => !twins(e, was).length)
  const parts = fresh.length ? fresh : after.filter((e) => !twins(e, was).some((o) => near(o, e)))
  const first = parts[0]
  if (!first) return
  let { x, y } = first
  let right = x + first.w, bottom = y + first.h, chars = 0
  for (const p of parts) {
    x = Math.min(x, p.x); y = Math.min(y, p.y)
    right = Math.max(right, p.x + p.w); bottom = Math.max(bottom, p.y + p.h)
    chars += p.text?.length ?? 0
  }
  return { box: { x, y, w: right - x, h: bottom - y }, chars }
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

/** The browser's picture stream. Pictures only arrive when something on the page changes. */
class Footage {
  private readonly dir: string
  private readonly writes: Promise<void>[] = []
  readonly shots: { at: number; file: string }[] = []
  lastAt = 0

  constructor(dir: string) { this.dir = dir }

  /** Pictures up to `width` by `height` real pixels. */
  async start(cdp: CDPSession, width: number, height: number) {
    await mkdir(this.dir, { recursive: true })
    cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {})
      const file = `${String(this.shots.length).padStart(6, "0")}.jpg`
      this.lastAt = metadata.timestamp ? metadata.timestamp * 1000 : now()
      this.shots.push({ at: this.lastAt, file })
      this.writes.push(writeFile(join(this.dir, file), Buffer.from(data, "base64")))
    })
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, maxWidth: width, maxHeight: height })
  }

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
  private readonly page: Page
  private readonly footage: Footage
  private readonly size: { width: number; height: number }
  private readonly touch: boolean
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
  readonly path: (Point & { at: number })[] = []

  constructor(page: Page, footage: Footage, size: { width: number; height: number }, touch: boolean) {
    this.touch = touch
    this.page = page
    this.footage = footage
    this.size = size
    this.pointer = { x: size.width * 0.8, y: size.height * 0.88 }
    page.on("request", (r) => { if (["document", "xhr", "fetch", "script", "stylesheet"].includes(r.resourceType())) this.requests.set(r, now()) })
    page.on("requestfinished", (r) => this.requests.delete(r))
    page.on("requestfailed", (r) => this.requests.delete(r))
  }

  caption = (text: string) => { this.label = text }

  look = async (target: Locator, { holdMs }: { holdMs?: number } = {}) => {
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
  }

  private async see(): Promise<Element[]> {
    const { at, elements } = await this.page.evaluate(survey)
    this.seen.push({ at, elements })
    return elements
  }

  /** Waits for the page to stop moving, and for whatever it began to load after `since`. */
  private async settle(since = 0) {
    const start = now()
    while (now() - start < PATIENCE_MS) {
      const quiet = now() - Math.max(this.footage.lastAt, start)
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

  /** Marks part of the picture that isn't an element, for as long as it matters. */
  private region(id: string, box: Box, from: number): string {
    this.regions.push({ id, ...box, from, to: Infinity })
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
    const mine = await target.evaluate((el) => el.ownerDocument.defaultView === window.top)
    if (mine) {
      const { asked, elements, at } = await target.evaluate(survey)
      this.seen.push({ at, elements })
      if (asked) return { id: asked, box, chars: lettersIn(box, elements) }
    }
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
    return this.follow(action, id, work, action === "look" ? readingMs(chars) : 0)
  }

  /** Cues `id`, does `work`, and if something else on the page changed, cues that too. */
  private async follow(action: Cue["action"], id: string, work: () => Promise<unknown>, holdMs = 0) {
    const before = await this.see().catch(() => [])
    this.cue(action, id)
    const start = now()
    const result = await work()
    // A finger lifts off, and leaves nothing hovered.
    if (this.touch) await this.originals.move.call(this.page.mouse, -1, -1)
    await this.settle(start)
    const after = await this.see().catch(() => before)
    const drop = (list: Element[]) => list.filter((e) => e.id !== id)
    const news = changed(drop(before), drop(after))
    if (!news) {
      this.owe(Math.max(LINGER_MS + holdMs - (now() - start), QUIET_MS), after.find((e) => e.id === id))
      return result
    }
    // Let the click land before attention moves on.
    await sleep(Math.max(500 - (now() - start), 0))
    const { width, height } = this.size
    const all = news.box.w * news.box.h > width * height * PAGE_SIZED
    const label = this.label
    this.label = undefined
    this.cue("look", all ? PAGE_ID : this.region(`change-${++this.count}`, news.box, now()))
    this.label = label
    // A change beside the target is already in view; one elsewhere takes the eye and the camera a moment to reach.
    const target = after.find((e) => e.id === id) ?? before.find((e) => e.id === id)
    const beside = target && !all && apart(target, news.box) < 90
    this.owe(LINGER_MS + Math.max(holdMs, beside ? 250 : readingMs(Math.min(news.chars, 16))), all ? undefined : news.box)
    return result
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
    const { page } = this
    const { mouse, keyboard } = page
    this.originals.move = mouse.move
    this.originals.type = keyboard.type

    const frames: Record<string, (this: Frame, selector: string, ...rest: any[]) => Promise<unknown>> = Object.getPrototypeOf(page.mainFrame())
    const wrap = (name: string, paced: (raw: (...rest: any[]) => Promise<unknown>, target: Locator, rest: any[], frame: Frame) => Promise<unknown>) => {
      const original = frames[name]
      if (!original) throw new Error(`this Playwright has no ${name} action`)
      const director = this
      frames[name] = function (selector, ...rest) {
        const raw = (...args: any[]) => original.call(this, selector, ...args)
        const called = new Error().stack
        const options = rest.at(-1)
        const all = this.locator(selector)
        // Actions that Lens itself makes, on another page, or off camera run as they are.
        const done = !director.paced || this.page() !== page ? raw(...rest)
          : director.quietly(() => paced(raw, options?.strict ? all : all.first(), rest, this))
        return done.catch((e: Error) => {
          e.stack += `\n${called}` // The wrapping hides which line of the script this was.
          throw e
        })
      }
    }

    for (const name of ["click", "dblclick", "tap"]) {
      wrap(name, (raw, target, rest) => this.act("click", target, () => raw(...rest), rest[0]?.position))
    }
    for (const name of ["check", "uncheck", "selectOption"]) {
      wrap(name, (raw, target, rest) => this.act("click", target, () => raw(...rest)))
    }
    wrap("hover", (raw, target, rest) => this.act("look", target, () => raw(...rest), rest[0]?.position))
    wrap("press", (raw, target, rest) => this.act("type", target, () => raw(...rest)))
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
      return this.follow("click", drag, async () => {
        await mouse.down()
        await sleep(120)
        await this.glide(end, 40, true)
        await sleep(120)
        await mouse.up()
      })
    })

    const { down, up, wheel } = mouse
    const { press } = keyboard
    mouse.move = async (x, y, options) => {
      if (!this.paced) return this.originals.move.call(mouse, x, y, options)
      await this.quietly(async () => {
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
        await this.begin()
        this.cue("click", this.region(`target-${++this.count}`, { x: x - 60, y: y - 40, w: 120, h: 80 }, now()))
      }
      return down.call(mouse, options)
    }
    mouse.up = async (options) => { this.down = false; return up.call(mouse, options) }
    mouse.click = async (x, y, options) => {
      await mouse.move(x, y)
      for (let i = 0; i < (options?.clickCount ?? 1); i++) { await mouse.down(options); await mouse.up(options) }
      if (this.paced) { await this.settle(); this.owe(LINGER_MS) }
    }
    mouse.wheel = async (dx, dy) => {
      if (!this.paced) return wheel.call(mouse, dx, dy)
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
    const focused = async () => (await this.find(page.locator(":focus").first()).catch(() => undefined))?.id ?? PAGE_ID
    keyboard.press = async (key, options) => {
      if (!this.paced) return press.call(keyboard, key, options)
      await this.quietly(async () => {
        await this.begin()
        await this.rest()
        await this.follow("look", PAGE_ID, () => press.call(keyboard, key, options))
      })
    }
    keyboard.type = async (text, options) => {
      if (!this.paced) return this.originals.type.call(keyboard, text, options)
      await this.quietly(async () => {
        await this.begin()
        await this.follow("type", await focused(), () => this.keys(text))
      })
    }
  }

  /** Runs `work` with the actions it makes itself left alone. */
  private async quietly<T>(work: () => Promise<T>): Promise<T> {
    const paced = this.paced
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
      cues: this.clock.during(this.cues).map(({ at, ...c }) => ({ tMs: ms(at), ...c, holdMs: c.holdMs === undefined ? undefined : ms(c.holdMs) })),
      cursor: this.clock.place(this.path).map(({ at, x, y }) => ({ tMs: ms(at), x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 })),
    }
  }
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

async function record({ script, out, url, width, height, phone = false, browser: chosen }: Options) {
  const file = resolve(script)
  if (!existsSync(file)) throw new Error(`${script} doesn't exist`)
  const { chromium, devices } = playwright(file)
  const demo: { default?: (demo: Demo) => Promise<void>; use?: BrowserContextOptions } = await import(pathToFileURL(file).href)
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
    const director = new Director(page, footage, size, phone)
    await footage.start(await context.newCDPSession(page), width * density, height * density)
    director.direct()
    const sampling = director.sample()
    if (url) await page.goto(url)
    const { caption, look, offCamera } = director
    await demo.default({ page, context, caption, look, offCamera, phone })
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
    await writeFile(join(out, "take.json"), JSON.stringify(director.take("footage.ffconcat", shots.map((s) => s.at))))
  } finally {
    await browser.close()
  }
}

if (process.argv[2]) {
  const options: Options = JSON.parse(process.argv[2])
  const code = await record(options).then(() => 0, (e: unknown) => {
    if (!(e instanceof Error)) throw e
    // Playwright's message says what it was waiting for; the script's own line says where.
    const at = e.stack?.split("\n").find((line) => line.includes(pathToFileURL(resolve(options.script)).href))
    const line = at && /:(\d+):\d+\)?$/.exec(at)?.[1]
    console.error(line ? `${options.script}:${line}: ${e.message}` : e.message)
    return 1
  })
  // The page sampler may still be waiting on a page that is gone.
  process.exit(code)
}
