# How it works

Lens has the whole take before it plans anything. So it can do what a live cursor follower can't, and start moving before the click.

## 1. Record

`lens film` runs your script with the Playwright in your project. The recorder steps in between the script and Playwright's actions. Before each one it scrolls the target into view if it has to and moves the pointer there along a slight arc. Then it lets Playwright do the action, and waits for the page to stop loading and moving. It holds there for as long as the change takes to read, less if the next action is part of what just appeared, like picking from a menu.

Three things are written down as this happens. Chromium sends a picture each time the page changes, at twice the window's resolution. The recorder lists the text and controls on screen about ten times a second. It also marks each action, and compares the page before and after to find what changed. That change becomes something for the camera to show.

The pointer isn't in the pictures. Lens draws it afterwards, so it stays sharp up close.

Code: [recorder.ts](../recorder/recorder.ts), which `lens` carries inside its binary

## 2. Find what matters

Focus in a real session is noisy. It flickers over every row the pointer crosses. Lens turns focus and cues into a short list of beats. A beat has one target, the time it matters, the part that must stay visible, and an estimate of how long it takes to read.

Glances shorter than 650 ms are dropped, or 1 second in a take that has cues. The median box over a beat stands for its target, so layout jitter doesn't matter. When a menu opens over the target, the menu joins the shot.

Code: [beats.blood](../src/beats.blood)

## 3. Frame each group

For one or more beats in a row, Lens works out a single camera position that keeps every target inside the safe area with its text at a comfortable size. It tries standing back too, because a tight shot that cuts sentences in half reads worse than a slightly smaller one. The safe area is smaller in portrait, where phone apps draw their own controls, and leaves room for captions.

Code: [frame.blood](../src/frame.blood)

## 4. Choose the cuts

Any split of the beats into groups is a possible plan. Each has a cost: small type, cut-off words, each move and its length, arriving late, and leaving before something is read. Dynamic programming finds the cheapest split, considering up to eight beats per shot. The result is the minimum under those costs, not the end state of a control loop, so nothing can oscillate. Planning a ten minute take means 200 cues and takes around 11 ms.

Portrait and landscape are planned separately from the same beats. That is why a phone version often has different cuts, not only a different crop.

Code: [plan.blood](../src/plan.blood)

## 5. Move

Between shots the camera follows the path from van Wijk and Nuij's [Smooth and efficient zooming and panning](https://doi.org/10.1109/INFVIS.2003.1249004) (2003). Over a long distance it pulls back, travels and pushes in as one curve. The camera aims to land 750 ms before a click, and leaves only after the result has been up for 750 ms.

With `--reduced-motion` nothing slides. Lens cuts, with a 260 ms dissolve.

Code: [flight.blood](../src/flight.blood)

## 6. Render

The camera is exactly still between moves, so most frames differ from the last one only near the pointer. Each worker keeps its previous frame and redraws just that part. A test checks that this gives the same bytes as drawing every frame from scratch. In a recording, each picture is decoded once and shared by every frame that shows it. Frames reach ffmpeg as BT.709 YUV.

Code: [reel.blood](../src/reel.blood)

## The comparison

`lens check` and `lens compare` score Lens against a camera that follows the cursor. Both are scored by the same function, from the take's cues, over the second around each cue (400 ms before to 600 ms after).

- **In frame** means the whole target is in the picture.
- **Readable** means it is in frame, its type is at least 72% of the comfortable size, and the picture is moving slower than a tenth of its width per second.
- **Reversals** counts changes of direction of more than about 100 degrees.

The follower is a critically damped spring with a fixed zoom that stops at the edges of the scene. Lens tries seven zoom levels for it and keeps the one that scores best on that take, which a live recorder could not do.

The metrics share one idea of "comfortable type" with the planner, so treat them as a check on the result and not as proof that people prefer it. We have not run a viewer study. The numbers in the README come from one 15 second take that was written for this project.
