# Demo scripts

A demo script is a `.js` or `.ts` file that uses your app through [Playwright](https://playwright.dev/docs/api/class-page). `lens film` runs it in a real browser, slowed to the pace of a person, and films what happens.

```js
export default async ({ page, caption }) => {
  await page.goto("http://localhost:3000")

  caption("Search narrows as you type")
  await page.getByPlaceholder("Search issues").fill("coupon")
  await page.getByRole("link", { name: "Checkout total is wrong" }).click()
}
```

`lens film demo.js` writes `demo.mp4`. `-o` picks another name or another kind of file.

You don't need waits, zooms or pointer moves. Lens glides the pointer to each target, types letter by letter, waits for the page to settle, and stays long enough to read what changed.

## What the script gets

- `page` and `context` are Playwright's own.
- `caption(text)` shows `text` with the next thing the script does. It can be in any language and have emoji, as long as your computer has a font for it.
- `look(locator)` points the camera at something without touching it. `look(locator, { holdMs: 3000 })` stays for three seconds.
- `phone` is `true` when `--phone` runs the script again in a phone's window.
- `before` is `true` when [`--before`](pull-requests.md) runs the script on the older version of your app.
- `offCamera(async () => { ... })` does its work at full speed and cuts it out of the clip. Use it to sign in or fill in test data halfway through.

Filming starts at the first action, so loading the page is never in the clip.

## Browser settings

Export `use` to set any [Playwright context option](https://playwright.dev/docs/api/class-browser#browser-new-context), such as a saved login or dark mode:

```js
export const use = { storageState: "login.json", colorScheme: "dark" }
```

Lens sets the viewport and pixel ratio itself. Change the window with `--window 1440x900`.

`--url http://localhost:3000` opens that page first and resolves the script's paths from it, so one script can film your machine and a preview deployment.

## The phone version

`lens film demo.js -o demo.mp4 --phone phone.mp4` runs the script twice, the second time in a window 390 pixels wide with touch turned on. Your app sees a phone and lays itself out for one.

Where the steps differ, say so:

```js
if (phone) await page.getByRole("button", { name: "Menu" }).click()
await page.getByRole("link", { name: "Billing" }).click()
```

The second run starts with a fresh browser, but your server keeps what the first run did. If that matters, reset it at the top of the script inside `offCamera`.

For an app that has no small layout, frame the desktop version for a phone instead with `--portrait`.

## What each action looks like

| In the script | In the clip |
|---|---|
| `click`, `check` | The pointer glides over and clicks, or a finger taps on a phone. If something else on the page changes, the camera shows that next, even when the change is a chart or a color with no text in it |
| `selectOption` | The menu opens, and the pointer picks from it |
| `fill`, `pressSequentially`, `keyboard.type` | Text appears letter by letter, and the pointer gets out of the way |
| `fill` on a range input | The pointer drags the handle to the value |
| `press` with a modifier | The keys show as a caption, like `Ctrl + K`, unless you wrote one |
| `keyboard.press` | The camera is already where the key will do something |
| `goto`, `reload`, `goBack` after filming began | A cut to the new page, without the loading |
| `hover` | The pointer rests there while the text is read |
| `dragTo` | One shot shows both ends |
| `mouse.wheel` | A smooth scroll |
| Anything that opens a tab or popup | The picture cuts to the new tab, and back when it closes |
| Any action in an iframe | The same as in the page |
| Any action on something out of view | The page scrolls to it first |

## When something is wrong

Lens prints Playwright's error with the line of your script, and exits with status 1. It checks for ffmpeg and for the folder you are writing to before it opens the browser. It doesn't touch the clip from last time.

```console
$ lens film demo.js -o demo.mp4
demo.js:6: locator.click: Timeout 30000ms exceeded.
```

## Filming it again

`--keep take/` keeps the recording. You can then change the framing without running the app:

```sh
lens film demo.js --keep take/
lens render take/take.json -o square.mp4 --size 1080x1080
lens render take/take.json -o demo.mp4 --edits cuts.toml
```

`lens shots take/take.json -o shots.png` puts a picture of every action's result on one page, which is the quickest way to check a clip.

The folder holds screenshots of everything the browser showed, so treat it like any other recording of your app.

## What it can't film

- Windows that belong to the browser or the system: `alert` and `confirm`, file pickers, permission questions. Playwright answers them without showing them.
- Browsers other than Chromium.
- Sound from the app. Use `--audio` to put a track under the clip.

A `<select>` opens its menu outside the page too, so Lens draws a plain one in its place while the pointer picks. The page never handles that menu's clicks, only the change your script asked for.
