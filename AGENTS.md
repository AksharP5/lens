# Working on Lens

Lens turns a run of a real app into a clip that people want to watch. Its users are developers who show their work: in a pull request, a README or a post. When two choices are close, take the one that makes the clip easier to follow.

- `src/` is Blood, pinned to 0.0.19. `recorder/recorder.ts` drives the browser. Lens carries the recorder inside its binary, so run `./tools/bake-recorder` after changing it.
- Check with `blood check && blood test`, then `blood build -o lens && npm run check && npm test`. The last one films real pages, so it needs ffmpeg and Playwright's Chromium.
- Tests passing doesn't mean a clip looks right. After changing anything that draws, moves or paces, film `examples/tracker/demo.ts` with `--keep`, open `lens shots`, and look.
- The same take always gives the same frames. Nothing in planning or drawing may read a clock or a random number.
- A take is the only thing the recorder and the planner share. `docs/take.md` describes it, and a new field there is optional.
- Everything in `assets/` comes from `./tools/media`. Numbers in the README come from `./tools/bench`, `blood bench` and `lens check`.
- Write docs in plain words, for someone who has never seen the project.
- Merging to `main` releases nothing. Pushing a tag like `v0.1.0` builds the binaries and publishes them, so only a maintainer does that, after changing the version in `package.blood` and `src/main.blood`.
