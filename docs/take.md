# The take format

A take is one JSON object. It says what was on screen, moment by moment, and what mattered.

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
- `label` becomes a caption.
- `holdMs` is how long the viewer needs. Without it, Lens estimates from the amount of text.

`cursor` is where the pointer was. Lens draws the pointer from it, but doesn't aim the camera with it.

```json
"cursor": [{ "tMs": 0, "x": 900, "y": 520 }, { "tMs": 16, "x": 898, "y": 521 }]
```

Elements can say how to draw them:

- `role` is `panel`, `button`, `input`, `row`, `badge`, `label`, `title`, `menu`, `avatar` or `status`. Anything else is a plain box.
- `tone` is `muted`, `accent`, `success`, `warning` or `danger`.
- `size` is the type size in CSS pixels. Without it, Lens guesses from the height of the box.

Lens skips every field it doesn't know, at every level, so a recorder can add its own.

## Filming a recording

`--video screen.mp4` films a real screen recording instead of drawing the boxes. The recording must show exactly the scene, from the same first moment. Its resolution can be anything. A 2x recording looks sharper up close.

Lens leaves the pointer to the recording. If the recording ends early, its last picture holds.

## Errors

Lens reads the whole take before it does anything. It names the frame, the element or the position in the file when something is wrong, and exits with status 1.
