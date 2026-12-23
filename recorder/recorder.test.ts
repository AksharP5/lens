// Films small pages with the built `lens`, a real browser and real ffmpeg, and looks at what came out.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { after, test } from "node:test"

type Take = {
  width: number
  pointer?: string
  durationMs: number
  pictures: number[]
  cues: { tMs: number; id: string; action: string; label?: string }[]
  frames: { tMs: number; elements: { id: string; text?: string }[] }[]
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

test("a script that fails says where, and leaves nothing behind", () => {
  const before = readdirSync(tmpdir()).filter((f) => f.startsWith("lens-"))
  const script = join(dir, "broken.ts")
  writeFileSync(script, `export default async ({ page }) => {\n  page.setDefaultTimeout(300)\n  await page.getByText("Nope").click()\n}\n`)
  const done = spawnSync(lens, ["film", script, "-o", join(dir, "never.mp4")], { encoding: "utf8", timeout: 60_000 })
  assert.equal(done.status, 1)
  assert.match(done.stderr, /broken\.ts:3: .*Timeout 300ms/)
  assert.ok(!readdirSync(dir).includes("never.mp4"))
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith("lens-")), before)
})
