---
name: lens
description: Film a web app with Lens, from a short Playwright script. Use when asked for a demo clip, screen recording or GIF of an app, or for a before and after video of a UI change in a pull request.
---

# Film an app with Lens

Lens runs a Playwright script against a real app and makes a finished clip: it moves the pointer, types, zooms, holds and adds captions. You write what happens, and Lens decides how it looks.

If `lens` isn't on the PATH, install it as https://github.com/AksharP5/lens#get-started says. The project being filmed needs `playwright` installed and its Chromium.

## 1. Pick one flow

Choose what the clip has to prove, in one sentence, and the fewest actions that prove it: usually 3 to 6, under 20 seconds. Start the app and open it, so you know the page, its data and its labels as they really are.

Done when you can name each action and what the viewer sees change after it.

## 2. Write the script

```js
// demo.js
export default async ({ page, caption, look, offCamera, phone, before }) => {
  await page.goto("/issues")

  caption("Search narrows as you type")
  await page.getByPlaceholder("Search issues").fill("coupon")
  await page.getByRole("link", { name: "Checkout total is wrong" }).click()
}
```

- Write actions only. Lens adds every wait, scroll, pointer move and zoom.
- Find things by role, label or placeholder. Captions come from what the viewer gains, under 40 characters, and only where the picture doesn't already say it.
- `caption(text)` shows with the next action. `look(locator)` points at a result that no action touches.
- `offCamera(async () => { ... })` hides setup in the middle. Setup before the first action is never filmed.
- Sign in through `export const use = { storageState: "login.json" }`, so no password is typed on camera.
- Use data you would show a stranger. The recording is of the real screen.
- `phone` and `before` are true in those runs. Branch on them where the steps differ.

## 3. Film it

```sh
lens film demo.js --url http://localhost:3000 -o demo.mp4 --phone phone.mp4 --keep take/
```

Leave out `--phone` if nobody will watch on one. When a step fails, Lens prints its line in the script.

**For a pull request**, film the change against the version before it. Both run the same script:

```sh
lens film change.js --before https://app.example.com --url http://localhost:3000 -o change.mp4 --keep take/
```

If only one version can run at a time, film each with its own `--keep`, then `lens diff before/take.json after/take.json -o change.mp4`. Give steps the old version lacks an `if (!before)`.

## 4. Look at it

You can't play a video, so look at a picture of what every action did:

```sh
lens shots take/take.json -o shots.png
lens shots take/phone/take.json --portrait -o phone-shots.png
```

For a before and after clip, take frames from the video itself: `ffmpeg -i change.mp4 -vf fps=1,scale=960:-2 frame-%02d.png`.

Check each picture: the thing its action changed is in frame and readable, the text isn't cut off, and nothing private, empty or broken is showing. Fix the script and film again. When only the framing is wrong, `lens render take/take.json --edits cuts.toml` reframes without running the app, and https://github.com/AksharP5/lens/blob/main/docs/edits.md has the format.

Done when every picture passes, on every clip you were asked for.

## 5. Hand it over

Give the file paths, what the clip shows, and the command that makes it again. Keep the script in the project, so the next change can be filmed with it.

GitHub plays an `.mp4` that a person drags into a description. To put a clip in a pull request yourself, write a `.webp` with `--fps 30`, push it to a branch that holds only media, and embed it as an image. Pushing a recording publishes it to everyone who can read that repository, so get a yes first.
