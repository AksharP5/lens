# The take format

A take is one JSON object. It says what was on screen, moment by moment, and what mattered. `lens film` writes one for you. This page is for writing your own, or reading the one it made.

```json
{
  "version": 1,
  "width": 1440,
  "height": 900,
  "durationMs": 12000,
  "frames": [
    {
      "tMs": 0,
      "elements": [{ "id": "search", "x": 40, "y": 60, "w": 300, "h": 44, "text": "Search" }],
      "focus": "search"
    }
  ]
}
```

That is a complete take. Lens plans it as it stands.

- `width` and `height` are the size of the scene in CSS pixels. Every box uses the same pixels, measured from the top left.
- Each frame is a full snapshot of the elements on screen, listed back to front. An element missing from a frame is gone.
- Frames are sorted by `tMs`, whole milliseconds from the start. The first is at 0. Add one when something changes. There is no fixed rate.
- `id` names an element. Keep it the same from frame to frame, or Lens can't tell that a box moved.
- `text` is what the element says. Lens uses it to work out how close to stand and how long to wait.
- `focus` is the id of the element with attention, from keyboard focus or hover. It can flicker. Lens ignores changes that don't last.

## Optional fields

Lens reads these when they are there, and they make a better clip.

`cues` marks what was done on purpose. With cues, Lens knows a click from a pointer passing by.

```json
"cues": [
  { "tMs": 2200, "id": "search", "action": "type", "label": "Find the issue" },
  { "tMs": 7900, "id": "status", "action": "click", "holdMs": 1800 }
]
```

- `action` is `click`, `type` or `look`. Lens draws a ripple for a click.
- `label` becomes a caption. Lens has letters for Latin, Greek and Cyrillic. For others, and for emoji, add `drawings`.
- `holdMs` is how long the viewer needs. Without it, Lens estimates from the amount of text.

`drawings` has pictures of the parts of captions that Lens has no letters for, as PNG files beside the take:

```json
"drawings": { "🚀": "rocket.png", "課題": "issue.png" }
```

Each has a clear background and is twice as tall as the type size, with the baseline 68% of the way down. Lens gives anything black in it the caption's own color. `lens film` makes these for you.

`cursor` is where the pointer was. Lens draws the pointer from it, but doesn't aim the camera with it.

```json
"cursor": [{ "tMs": 0, "x": 900, "y": 520 }, { "tMs": 16, "x": 898, "y": 521 }]
```

On a phone, add `"pointer": "touch"`. Lens then draws a finger, and only while it touches.

Elements can say how to draw them:

- `role` is `panel`, `button`, `input`, `row`, `badge`, `label`, `title`, `menu`, `avatar` or `status`. Anything else is a plain box.
- `tone` is `muted`, `accent`, `success`, `warning` or `danger`.
- `align` is `center` or `right` when the text doesn't start at the left.
- `size` is the type size in CSS pixels. Without it, Lens guesses from the height of the box.

Lens skips every field it doesn't know, at every level, so a recorder can add its own.

## Filming a recording

Without a recording, Lens draws the boxes and text itself. To film real pixels, name the recording in the take:

```json
"video": "screen.mp4"
```

The path starts from the take's own folder. The recording must show exactly the scene, from the same first moment, without the pointer. Lens draws the pointer from `cursor`. The resolution can be anything. A 2x recording looks sharper up close. If the recording ends early, its last picture holds.

`pictures` is for a recording whose pictures don't come at a steady rate, like the ones `lens film` makes. It lists when each picture begins, in milliseconds. The first is at 0.

`steps` is where the script began each thing it did, for `lens diff`. A step's `name` is anything that stays the same between two recordings. Everything on screen should be at rest when a step begins, because Lens may pause there to let the other recording catch up. A recording that Lens pauses needs `pictures`.

```json
"steps": [{ "tMs": 1141, "name": "8:57" }, { "tMs": 4581, "name": "10:54" }]
```

If the pointer is already in the recording, leave `video` out and pass `--video screen.mp4` instead. Lens then draws no pointer and no ripples.

## Errors

Lens reads the whole take before it does anything. It names the frame, the element or the position in the file when something is wrong, and exits with status 1.
