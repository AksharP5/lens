<div align="center">

<img src="assets/icon.svg" width="72" height="72" alt="">

# Lens

**A camera director for software demos.**

[Get started](#get-started) · [Take format](docs/take.md) · [Hand-made shots](docs/edits.md) · [How it works](docs/how-it-works.md)

<img src="assets/recompose.webp" width="100%" alt="One issue tracker demo filmed in landscape and portrait at the same time. A small map shows where each camera is pointing.">

One take, planned separately for a wide screen and a phone. Lens rendered every pixel of it.

</div>

Give Lens a JSON file that says where things were on screen and what was clicked. It plans the camera for the whole take, then renders the clip. It zooms in before the click, holds still while you read, and moves on when attention does.

- **Two shapes from one take.** Portrait gets its own cuts, not a crop of the landscape version.
- **Nothing jitters.** Between moves the camera is exactly still, whatever the pointer does.
- **Text stays readable.** Lens picks the distance from the size of the type, and widens the shot when a menu opens.
- **Your shots win.** Frame any moment yourself in a few lines of TOML. Lens plans around it.
- **Same input, same frames.** There is no randomness and no clock.
- **Real footage works too.** Pass a screen recording with `--video` and Lens films that.

Lens is written in [Blood](https://github.com/anomalyco/blood). The planner, the text and shape rasterizer, the video sampling and the threading are all Blood. ffmpeg only encodes and decodes.

## Get started

You need [Blood](https://github.com/anomalyco/blood#get-started) 0.0.19 and ffmpeg.

```sh
git clone https://github.com/AksharP5/lens && cd lens
blood pkg fetch
blood build -o lens

./lens example -o take.json
./lens render take.json -o demo.mp4
./lens render take.json -o phone.mp4 --portrait
```

See the plan without rendering anything:

```console
$ ./lens plan take.json --portrait
from    to      zoom   shows
0.00    0.70    1.0x   everything
1.45    6.32    2.8x   search + issue + detail-title
7.42    9.90    3.9x   status
10.88   13.20   2.9x   back + issue
14.30   15.00   1.0x   everything
```

## Film your own app

A take is a list of snapshots. This is a complete one:

```json
{
  "version": 1, "width": 1440, "height": 900, "durationMs": 12000,
  "frames": [
    { "tMs": 0, "focus": "search",
      "elements": [{ "id": "search", "x": 40, "y": 60, "w": 300, "h": 44, "text": "Search" }] }
  ]
}
```

Add `cues` to mark clicks and captions, and `cursor` for the pointer. [The format](docs/take.md) fits on one page, and Lens skips fields it doesn't know.

If you also have a recording of the same session, film that instead of the drawn boxes:

```sh
./lens render take.json --video screen.mp4 -o demo.mp4
```

## Commands

| Command | What it does |
|---|---|
| `lens render` | Films a take as `.mp4`, `.mov`, `.webm`, `.webp` or `.gif`. `-o -` writes raw video and doesn't need ffmpeg |
| `lens still` | Saves one frame as a PNG |
| `lens plan` | Prints the shot list. `-o track.json` writes the camera for every frame, for another renderer |
| `lens check` | Scores the plan against a camera that follows the cursor |
| `lens compare` | Films both cameras side by side |
| `lens recompose` | Films landscape and portrait side by side |
| `lens example` | Writes the example take |

The options you will want most are `--portrait`, `--size 1080x1080`, `--fps 30`, `--edits cuts.toml`, `--light` and `--reduced-motion`. The last one cuts between shots instead of moving. `lens render --help` lists the rest.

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

| | Time | |
|---|--:|--:|
| Plan the 15 second example | 0.09 ms | |
| Plan a 10 minute take with 200 cues | 11 ms | |
| Read that take, 18 MB of JSON | 46 ms | |
| Render 15 s of 1080p60, before encoding | 0.93 s | 971 frames/s |
| Render 15 s of 4K60, before encoding | 3.37 s | 267 frames/s |
| Render 15 s of 1080p60 to `.mp4` | 4.26 s | 211 frames/s |
| Film a 2880x1800 recording to 1080p60 `.mp4` | 10.6 s | 85 frames/s |

Measured on an Intel Core i5-14400F with 16 threads, ffmpeg 9.1 and Blood 0.0.19, on a desktop that was also running other programs. Render times are for the whole process, median of five runs. In the `.mp4` rows most of the time is ffmpeg.

Run `./tools/bench` and `blood bench` to measure your machine.

## Limits

- Lens doesn't record anything. You need something that writes the take.
- It draws a clean version of your interface from boxes and text, not a copy of it. There are no icons, images or custom fonts. Use `--video` for the real pixels.
- Text is set in Inter, in Latin-1 characters. Other scripts and emoji show as question marks. They work with `--video`.
- One wide shot is the only way it shows two distant things at once. It never splits the screen.
- Scrolling is a series of new positions to Lens. It frames the target where it settles, and doesn't track it on the way.
- There is no audio. Add it to the finished clip.
- It has been tested on Linux x86-64 only.
- Blood is pre-alpha. Lens pins 0.0.19, and a later release may not build it.

## Development

```sh
blood check
blood test
./tools/media       # remakes the example take and everything in assets/ that Lens films
./tools/bake-font   # remakes src/inter.blood from the Inter font files
```

[assets/demo.mp4](assets/demo.mp4) is the 30 second demo in full quality.

## License

[MIT](LICENSE). The Inter outlines in `src/inter.blood` are under the [SIL Open Font License](assets/fonts/Inter-LICENSE.txt).
