// Films small pages with the built `lens`, a real browser and real ffmpeg, and looks at what came out.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { after, test } from "node:test"
import { pathToFileURL } from "node:url"

type Take = {
  width: number
  pointer?: string
  durationMs: number
  pictures: number[]
  steps: { tMs: number; name: string }[]
  cues: { tMs: number; id: string; action: string; label?: string }[]
  frames: { tMs: number; elements: { id: string; x: number; y: number; text?: string }[] }[]
}

const lens = resolve("lens")
// Beside the project, so the scripts find its Playwright.
const dir = mkdtempSync(resolve(".test-"))
after(() => rmSync(dir, { recursive: true, force: true }))

function film(name: string, html: string, body: string) {
  const script = join(dir, `${name}.ts`)
  const keep = join(dir, name)
  writeFileSync(script, `const html = ${JSON.stringify(html)}\nexport default async ({ page, caption, look, offCamera }) => {\n${body}\n}\n`)
  const done = spawnSync(lens, ["film", script, "--keep", keep, "--window", "640x400"], { encoding: "utf8", timeout: 90_000 })
  const take = (): Take => JSON.parse(readFileSync(join(keep, "take.json"), "utf8"))
  return { script, keep, take, status: done.status, stderr: done.stderr }
}

/** The color at the middle of the filmed frame at `ms`. */
function colorAt(keep: string, ms: number): "red" | "green" | "blue" {
  const png = join(dir, "still.png")
  execFileSync(lens, ["still", join(keep, "take.json"), "--at", String(ms), "--size", "640x400", "-o", png])
  const [r = 0, g = 0, b = 0] = execFileSync("ffmpeg", ["-v", "error", "-i", png, "-vf", "crop=2:2:320:200,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
  return r > g && r > b ? "red" : g > b ? "green" : "blue"
}

test("the picture changes when the click does", () => {
  const { keep, take, status, stderr } = film("click", `<body style="margin:0;background:red;height:100vh">
    <button style="position:absolute;left:8px;top:8px" onclick="document.body.style.background = 'lime'">Go</button>`, `
    await page.setContent(html)
    await page.getByRole("button", { name: "Go" }).click()`)
  assert.equal(status, 0, stderr)
  const click = take().cues[0]
  assert.equal(click?.id, "go")
  assert.equal(colorAt(keep, click.tMs - 60), "red")
  assert.equal(colorAt(keep, click.tMs + 160), "green")
})

test("typing, its caption and what it changed are all in the take", () => {
  const { take, status, stderr } = film("type", `<input placeholder="Name" oninput="out.textContent = 'Hello ' + this.value"><p id="out" style="margin-top:200px">Nobody yet</p>`, `
    await page.setContent(html)
    caption("Say who you are")
    await page.getByPlaceholder("Name").fill("Ada")`)
  assert.equal(status, 0, stderr)
  const { cues, frames } = take()
  assert.deepEqual(cues.map((c) => [c.action, c.id, c.label]), [["type", "name", "Say who you are"], ["look", "change-1", undefined]])
  const said = frames.flatMap((f) => f.elements.filter((e) => e.id === "out").map((e) => e.text))
  assert.ok(said.includes("Hello A") || said.includes("Hello Ad"), "it types letter by letter")
  assert.equal(said.at(-1), "Hello Ada")
})

test("a caption can be in any script and have emoji", () => {
  const { keep, status, stderr } = film("scripts", `<button>One</button><button>Two</button><button>Three</button>`, `
    await page.setContent(html)
    caption("Ship it 🚀 today 1️⃣")
    await page.getByText("One").click()
    caption("課題を Lens で探す")
    await page.getByText("Two").click()
    caption("ابحث عن Lens بسرعة")
    await page.getByText("Three").click()`)
  assert.equal(status, 0, stderr)
  assert.equal(stderr, "")
  const { drawings } = JSON.parse(readFileSync(join(keep, "take.json"), "utf8")) as { drawings: Record<string, string> }
  assert.deepEqual(Object.keys(drawings), ["🚀", "1️⃣", "課題を", "で探す", "ابحث عن Lens بسرعة"])
})

test("what happens off camera isn't in the film", () => {
  const { keep, take, status, stderr } = film("cut", `<body style="margin:0;background:red;height:100vh"><button style="position:absolute">Go</button>`, `
    await page.setContent(html)
    await page.getByRole("button").click()
    await offCamera(async () => {
      await page.evaluate(() => { document.body.style.background = "blue" })
      await page.waitForTimeout(4000)
      await page.evaluate(() => { document.body.style.background = "lime" })
    })
    await page.getByRole("button").click()`)
  assert.equal(status, 0, stderr)
  const { durationMs, cues } = take()
  assert.equal(cues.length, 2, "one for each click")
  assert.ok(durationMs < 8000, `${durationMs} ms includes the wait`)
  const seen = new Set(Array.from({ length: 12 }, (_, i) => colorAt(keep, (durationMs - 1) * i / 11)))
  assert.deepEqual([...seen], ["red", "green"])
})

test("the camera follows a new tab, and comes back when it closes", () => {
  const { keep, take, status, stderr } = film("tab", `<body style="margin:0;background:red;height:100vh"><a style="position:absolute" href="/two" target="_blank" rel="opener">Open</a>`, `
    const two = '<body style="margin:0;background:lime;height:100vh"><button style="position:absolute" onclick="window.close()">Done</button>'
    await page.context().route("**/*", (r) => r.fulfill({ contentType: "text/html", body: r.request().url().endsWith("/two") ? two : html }))
    await page.goto("http://app.test/")
    const popup = page.waitForEvent("popup")
    await page.getByText("Open").click()
    await (await popup).getByText("Done").click()`)
  assert.equal(status, 0, stderr)
  const [open, , done] = take().cues
  assert.deepEqual([open?.id, done?.id], ["open", "tab-2/done"])
  assert.equal(colorAt(keep, open!.tMs + 200), "red", "the click lands before the cut")
  assert.equal(colorAt(keep, done!.tMs + 200), "green")
  assert.equal(colorAt(keep, take().durationMs - 1), "red")
})

test("the camera sees inside an iframe, and finds a change that is only a drawing", () => {
  const { take, status, stderr } = film("inside", `
    <iframe style="position:absolute;left:300px;top:200px;width:300px;height:150px;border:0" srcdoc="<body style='margin:0'><button onclick='said.textContent = &quot;Paid in full&quot;'>Pay</button><p id=said style='margin-top:90px'></p>"></iframe>
    <button onclick="document.querySelector('canvas').getContext('2d').fillRect(20, 20, 60, 60)">Draw</button>
    <canvas width="200" height="100" style="position:absolute;left:400px;top:0"></canvas>`, `
    await page.setContent(html)
    await page.frameLocator("iframe").getByText("Pay").click()
    await page.getByText("Draw").click()`)
  assert.equal(status, 0, stderr)
  const { cues, frames } = take()
  const boxes = cues.map((c) => frames.findLast((f) => f.tMs <= c.tMs + 1)?.elements.find((e) => e.id === c.id))
  const near = (i: number, x: number, y: number) => assert.ok(boxes[i] && Math.abs(boxes[i].x - x) < 8 && Math.abs(boxes[i].y - y) < 8, JSON.stringify(boxes[i]))
  assert.deepEqual(cues.map((c) => c.action), ["click", "look", "click", "look"])
  near(0, 300, 200)
  near(1, 300, 312)
  near(3, 420, 20)
})

test("a shortcut is filmed where it did something, not from far away first", () => {
  const { take, status, stderr } = film("shortcut", `<body onkeydown="if (event.key === 'k') found.textContent = 'Search everything'"><p id="found" style="position:absolute;left:300px;top:200px;margin:0"></p>`, `
    await page.setContent(html)
    await page.keyboard.press("Control+k")`)
  assert.equal(status, 0, stderr)
  const { cues, frames } = take()
  assert.deepEqual(cues.map((c) => c.label), ["Ctrl + K"])
  const box = frames.findLast((f) => f.tMs <= cues[0]!.tMs + 1)?.elements.find((e) => e.id === cues[0]!.id)
  assert.deepEqual([box?.x, box?.y], [300, 200])
})

test("the news when a panel closes isn't an icon that came with it", () => {
  const { take, status, stderr } = film("panel", `<div id="panel" style="position:fixed;inset:0;background:#ccc"><button onclick="panel.remove(); icon.hidden = false">Save</button></div>
    <button id="icon" hidden style="position:absolute;right:0;bottom:0;width:24px;height:24px"></button>`, `
    await page.setContent(html)
    await page.getByText("Save").click()`)
  assert.equal(status, 0, stderr)
  assert.deepEqual(take().cues.map((c) => c.id), ["save", "page"])
})

test("going to another page cuts to it, without the wait", () => {
  const { keep, take, status, stderr } = film("goto", "", `
    const color = (name) => '<body style="margin:0;background:' + name + ';height:100vh"><button style="position:absolute">Go</button>'
    await page.route("**/*", async (r) => {
      const next = r.request().url().endsWith("/two")
      if (next) await new Promise((done) => setTimeout(done, 3000))
      await r.fulfill({ contentType: "text/html", body: color(next ? "lime" : "red") })
    })
    await page.goto("http://app.test/")
    await page.getByRole("button").click()
    caption("Next door")
    await page.goto("http://app.test/two")`)
  assert.equal(status, 0, stderr)
  const { durationMs, cues } = take()
  assert.ok(durationMs < 7000, `${durationMs} ms includes the wait`)
  const last = cues.at(-1)!
  assert.deepEqual([last.id, last.label], ["page", "Next door"])
  assert.equal(colorAt(keep, last.tMs - 60), "red")
  assert.equal(colorAt(keep, last.tMs + 60), "green")
})

test("picking from a select shows its menu, and leaves the page as it was", () => {
  const { take, status, stderr } = film("select", `<select onchange="out.textContent = this.value + ' ' + document.querySelectorAll('lens-menu').length"><option>Any<option value="late">Late orders</select><p id="out"></p>`, `
    await page.setContent(html)
    await page.locator("select").selectOption("late")`)
  assert.equal(status, 0, stderr)
  const { cues, frames } = take()
  assert.equal(cues.filter((c) => c.action === "click")[1]?.id, "late-orders")
  assert.ok(frames.some((f) => f.elements.some((e) => e.id === "late-orders")))
  assert.equal(frames.at(-1)?.elements.find((e) => e.id === "out")?.text, "late 0")
})

test("two versions of a page play side by side, in step", () => {
  const page = (name: string, color: string, wait: number) => {
    const file = join(dir, `${name}.html`)
    writeFileSync(file, `<body style="margin:0;background:white;height:100vh"><button style="position:absolute" onclick="setTimeout(() => { document.body.style.background = '${color}' }, ${wait})">Go</button><p style="margin-top:80px">Ready`)
    return pathToFileURL(file).href
  }
  const script = join(dir, "pair.ts")
  const keep = join(dir, "pair")
  const out = join(dir, "pair.mp4")
  writeFileSync(script, `export default async ({ page, before }) => {
    await page.getByRole("button").click()
    await page.waitForFunction(() => document.body.style.background)
    if (!before) await page.getByText("Ready").hover()
    await page.getByRole("button").click()
  }`)
  const done = spawnSync(lens, ["film", script, "--before", page("old", "red", 1500), "--url", page("new", "lime", 0), "--window", "640x400", "--keep", keep, "-o", out], { encoding: "utf8", timeout: 90_000 })
  assert.equal(done.status, 0, done.stderr)
  const [before, after]: Take[] = [join(keep, "before"), keep].map((d) => JSON.parse(readFileSync(join(d, "take.json"), "utf8")))
  const names = (t?: Take) => t?.steps.map((s) => s.name)
  assert.deepEqual(names(before), [names(after)?.[0], names(after)?.[2]])
  const last = execFileSync("ffmpeg", ["-v", "error", "-sseof", "-0.2", "-i", out, "-vf", "scale=8:4", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
  const at = (x: number) => [...last.subarray((2 * 8 + x) * 3, (2 * 8 + x) * 3 + 3)]
  const [r = 0, g = 0] = at(2), [r2 = 0, g2 = 0] = at(5)
  assert.ok(r > g + 80 && g2 > r2 + 80, `${at(2)} and ${at(5)}`)
})

test("the phone version runs in a phone's window", () => {
  const script = join(dir, "phone.ts")
  const keep = join(dir, "phone")
  writeFileSync(script, `export default async ({ page, phone }) => {
    await page.setContent("<button>Go</button><p></p>")
    await page.evaluate((phone) => { document.querySelector("p").textContent = innerWidth + " " + phone }, phone)
    await page.getByRole("button").click()
  }`)
  const done = spawnSync(lens, ["film", script, "--phone", join(dir, "phone.mp4"), "--keep", keep], { encoding: "utf8", timeout: 90_000 })
  assert.equal(done.status, 0, done.stderr)
  const take: Take = JSON.parse(readFileSync(join(keep, "phone", "take.json"), "utf8"))
  assert.deepEqual([take.width, take.pointer], [390, "touch"])
  assert.ok(take.frames.some((f) => f.elements.some((e) => e.text === "390 true")))
  assert.deepEqual(readdirSync(keep), ["phone"])
  const size = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", join(dir, "phone.mp4")], { encoding: "utf8" })
  assert.equal(size.trim(), "1080,1920")
})

test("a track repeats under a clip and ends with it", () => {
  const [track, clip] = [join(dir, "track.wav"), join(dir, "heard.mp4")]
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=2", track])
  execFileSync(lens, ["render", "examples/take.json", "--audio", track, "--size", "320x180", "--fps", "10", "-o", clip])
  const long = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "csv=p=0", clip], { encoding: "utf8" })
  assert.deepEqual(long.trim().split("\n"), ["video,15.000000", "audio,15.000000"])
  const loud = (at: string) => Number(/mean_volume: (-?[\d.]+)/.exec(spawnSync("ffmpeg", ["-ss", at, "-t", "0.1", "-i", clip, "-vn", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr)?.[1])
  assert.ok(loud("9") > -30, "it still plays after the track would have run out")
  assert.ok(loud("14.85") < loud("9") - 12, "it fades")
})

test("a script that fails says where, and leaves nothing behind", () => {
  const before = readdirSync(tmpdir()).filter((f) => f.startsWith("lens-"))
  const script = join(dir, "broken.ts")
  writeFileSync(script, `export default async ({ page }) => {\n  page.setDefaultTimeout(300)\n  await page.getByText("Nope").click()\n}\n`)
  const done = spawnSync(lens, ["film", script, "-o", join(dir, "never.mp4")], { encoding: "utf8", timeout: 60_000 })
  assert.equal(done.status, 1)
  assert.match(done.stderr, /broken\.ts:3: click: Timeout 300ms/)
  assert.ok(!readdirSync(dir).includes("never.mp4"))
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith("lens-")), before)
})

test("the usual mistakes in a script are explained", () => {
  const says = (body: string, what: RegExp) => {
    const script = join(dir, "mistake.ts")
    writeFileSync(script, body)
    const done = spawnSync(lens, ["film", script, "-o", join(dir, "never.mp4")], { encoding: "utf8", timeout: 60_000 })
    assert.equal(done.status, 1)
    assert.match(done.stderr, what)
  }
  says(`export default async ({ page }) => {\n  await page.goto("http://localhost:1/")\n}\n`, /mistake\.ts:2: page\.goto: /)
  says(`export default async ({ page }) => {\n  await page.click("a"\n}\n`, /mistake\.ts:\d[\s\S]*SyntaxError/)
  says(`export default async () => {}\n`, /didn't open a page/)
})

test("without a name for the clip, it is named after the script", () => {
  writeFileSync(join(dir, "tour.ts"), `export default async ({ page }) => { await page.setContent("<button>Go</button>"); await page.getByRole("button").click() }\n`)
  const done = spawnSync(lens, ["film", "tour.ts"], { encoding: "utf8", timeout: 60_000, cwd: dir })
  assert.equal(done.status, 0, done.stderr)
  assert.ok(readdirSync(dir).includes("tour.mp4"))
})
