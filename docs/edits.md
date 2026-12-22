# Hand-made shots

An edit file lists the shots you want to frame yourself. Lens plans the rest around them.

```toml
[[shot]]
at = 8200
until = 9900
target = "status"
zoom = 5
format = "portrait"
```

```sh
lens render take.json -o phone.mp4 --portrait --edits cuts.toml
```

- `at` and `until` are in milliseconds. The camera has arrived by `at` and is still until `until`.
- `target` is an element id, or a list of them. Lens frames them together.
- `rect` is `[x, y, width, height]` in CSS pixels, for framing something that has no id.
- `zoom` sets how close to stand. At 1 the whole scene fits. Without it, Lens picks.
- `format` is `landscape` or `portrait`, for a shot that only suits one of them. Without it, the shot applies to both.

Each shot needs `at`, `until` and at least one of `target`, `rect` and `zoom`. Shots go in time order and can't overlap.

If less than a second and a half is left on either side of your shot, Lens gives that time to your shot instead of making a very short one. `lens plan take.json --edits cuts.toml` prints the result without rendering.

[examples/cuts.toml](../examples/cuts.toml) has one shot for each format.
