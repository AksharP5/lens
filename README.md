<div align="center">

<img src="assets/icon.svg" width="72" height="72" alt="">

# Lens

**A camera director for software demos.**

[Get started](#get-started) · [Demo scripts](docs/scripts.md) · [Pull requests](docs/pull-requests.md) · [Hand-made shots](docs/edits.md) · [How it works](docs/how-it-works.md)

<img src="assets/demo.webp" width="100%" alt="An issue tracker filmed on a desktop and on a phone, side by side. Bars underneath show each camera's shots.">

One 17 line script, run in a desktop window and again in a phone's. The bars are the shots Lens chose.

</div>

Write a short [Playwright](https://playwright.dev) script that uses your app. Lens runs it, records it, and gives you a clip with the zooms, the pointer and the captions done. When the app changes, run it again.

```js
// demo.js
export default async ({ page, caption }) => {
  await page.goto("https://demo.playwright.dev/todomvc")

  caption("Add things as you think of them")
  await page.getByPlaceholder("What needs to be done?").fill("Book flights")
  await page.keyboard.press("Enter")
}
```

```sh
lens film demo.js -o demo.mp4 --phone phone.mp4
```

- **You write no timings.** Lens moves the pointer, types and waits like a person, then shows what changed. It stays long enough to read, and no longer.
- **It moves before the click.** Lens knows the whole session before it plans the camera, so it arrives early and then holds still.
- **The phone version is your app on a phone.** `--phone` runs the script again in a phone's window, with taps instead of a pointer. It isn't a crop of the desktop.
- **Close-ups stay sharp.** Lens records at twice the window's resolution.
- **Your shots win.** Frame any moment yourself in a few lines of TOML. Lens plans around it.

Lens is written in [Blood](https://github.com/anomalyco/blood). The planner, the renderer and the threading are all Blood. A small TypeScript recorder drives the browser, and ffmpeg encodes and decodes.

## Get started

You need [Blood](https://github.com/anomalyco/blood#get-started) 0.0.19, ffmpeg, and Node 22.18 or newer.

```sh
git clone https://github.com/AksharP5/lens && cd lens
blood pkg fetch
blood build -o lens
```

Then, in the project you want to film, with `lens` on your `PATH`:

```sh
npm install -D playwright
npx playwright install chromium
lens film demo.js -o demo.mp4
```

[Demo scripts](docs/scripts.md) covers logins, sliders, dragging, setup off camera and what can't be filmed. [examples/tracker](examples/tracker/demo.ts) is the script behind the clip above.

## Ask your agent

Lens comes with a [skill](skills/lens/SKILL.md) that teaches a coding agent to write the script, film it, and check every step before handing it over.

```sh
npx skills add AksharP5/lens
```

Then ask for the clip:

> Film the new onboarding flow with Lens, for desktop and phone. Under 20 seconds.

> Make a before and after clip of this branch for the pull request.

## Show a change in a pull request

<img src="assets/diff.webp" width="100%" alt="The same clicks in two versions of an app, side by side. After the change, the status menu has colors, and picking one leaves a note.">

```sh
lens film status.ts --before https://app.example.com --url http://localhost:3000 -o status.mp4
```

One script, two versions of the app. Lens films both and keeps them in step, so whichever is faster waits for the other. [Clips for pull requests](docs/pull-requests.md) covers new features, and versions that can't run at the same time.

## Commands

| Command | What it does |
|---|---|
| `lens film` | Runs a script against your app and films it as `.mp4`, `.mov`, `.webm`, `.webp` or `.gif` |
| `lens diff` | Films two recordings of one script side by side, before a change and after it |
| `lens render` | Films a recording you already have. `-o -` writes raw video |
| `lens shots` | Saves a picture of every action's result on one page, to check a clip without playing it |
| `lens still` | Saves one frame as a PNG |
| `lens plan` | Prints the shot list. `-o track.json` writes the camera for every frame, for another renderer |
| `lens check` | Scores the plan against a camera that follows the cursor |
| `lens compare` | Films both cameras side by side |
| `lens recompose` | Films landscape and portrait side by side. `--phone take/phone/take.json` uses the real phone recording |
| `lens example` | Writes the example take |

`lens film --keep take/` keeps the recording, and the phone's in `take/phone/`. The other commands read its `take.json`, so you can try framings without running the app again.

The options you will want most are `--portrait`, `--size 1080x1080`, `--fps 30`, `--audio song.mp3`, `--edits cuts.toml`, `--light` and `--reduced-motion`. The last one cuts between shots instead of moving. The track under a clip repeats if it is short, and fades out at the end. `lens film --help` lists the rest.

## Without a browser

The camera doesn't need `lens film`. It works from a [take](docs/take.md), a JSON file that says where things were on screen and what was clicked. If you can write one for a terminal, a game or a native app, Lens can film it, from a screen recording or by drawing the boxes and text itself.

```sh
lens render take.json --video screen.mp4 -o demo.mp4
```

## Why not follow the cursor?

<img src="assets/compare.webp" width="100%" alt="The same take filmed two ways in portrait. The cursor follower drifts and cuts off text. Lens holds the target in frame.">

People wander, overshoot and hover over things they don't mean. A camera that follows the cursor films all of that. The example take is noisy on purpose, and the follower gets the zoom level that scores best on it.

| | Landscape, cursor | Landscape, Lens | Portrait, cursor | Portrait, Lens |
|---|--:|--:|--:|--:|
| Target in frame | 100% | 100% | 88% | 100% |
| Target readable | 88% | 100% | 53% | 97% |
| Camera at rest | 33% | 73% | 12% | 74% |
| Changes of direction | 9 | 3 | 20 | 3 |
| Top speed, widths per second | 1.0 | 3.7 | 2.9 | 5.0 |

On a wide screen a well-chosen follower does fine, and the difference is mostly calm. On a phone it loses the target. Lens moves less often but faster, so if quick moves bother your viewers, use `--reduced-motion`.

This is one 15 second take, scored by our own metric. [How the score works](docs/how-it-works.md#the-comparison) explains what it can and can't tell you. Run `lens check` on your own take.

## Speed

Recording runs in real time, because a person has to be able to follow it. Everything after that is quicker than watching the clip.

| | Time | |
|---|--:|--:|
| Script to finished clips, 18 s demo, desktop and phone | 53 s | |
| Render the desktop one again to 1080p60 `.mp4` | 6.5 s | 163 frames/s |
| Plan the camera for a 15 second take | 0.08 ms | |
| Plan the camera for a 10 minute take with 200 cues | 11 ms | |
| Render 15 s of drawn 1080p60, before encoding | 0.83 s | 1079 frames/s |
| Render 15 s of drawn 4K60, before encoding | 2.99 s | 301 frames/s |
| Render 15 s from a 2880x1800 screen recording to `.mp4` | 8.29 s | 109 frames/s |

Measured on an Intel Core i5-14400F with 16 threads, ffmpeg 9.1 and Blood 0.0.19, on a desktop that was also running other programs. Render times are for the whole process, median of five runs. The first row is one run.

Run `./tools/bench` and `blood bench` to measure your machine.

## Limits

- `lens film` films web pages in Chromium. It can't show `alert` boxes, file pickers or other windows that aren't part of a page. [The full list](docs/scripts.md#what-it-cant-film).
- Two recordings of the same script differ by a few milliseconds, as your app does. Rendering one recording twice gives the same frames.
- A page that repaints all the time at a large window size records at about 40 frames a second, not 60.
- One wide shot is the only way it shows two distant things in one page at once. It doesn't split the page.
- Captions can be in any language written in Latin, Greek or Cyrillic letters. Lens warns you about others and about emoji, and shows a question mark. Your app's own text isn't affected.
- It records no sound from the app. `--audio song.mp3` plays a track under the clip.
- It runs on Linux and on Macs with Apple silicon. Its tests, which film real pages, pass on both. It hasn't been tried on Windows or on Intel Macs.
- Blood is pre-alpha. Lens pins 0.0.19, and a later release may not build it.

## Development

```sh
blood check && blood test
npm install && npm run check && npm test   # the recorder, against a real browser
./tools/bake-recorder                      # puts recorder/recorder.ts into the binary's source
./tools/media                              # films everything in assets/ again
./tools/bake-font                          # remakes src/inter.blood from the Inter font files
```

[assets/demo.mp4](assets/demo.mp4) is the clip at the top in full quality.

## License

[MIT](LICENSE). The Inter outlines in `src/inter.blood` are under the [SIL Open Font License](assets/fonts/Inter-LICENSE.txt).
