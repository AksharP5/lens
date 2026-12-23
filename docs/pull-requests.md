# Clips for pull requests

Lens can run one script against two versions of your app and film them side by side. A reviewer sees what changed without checking out the branch.

```sh
lens film status.js --before https://app.example.com --url http://localhost:3000 -o status.mp4
```

`--before` is the older version, such as production or a server running `main`. `--url` is your branch. The script opens on that page, so it doesn't need a `page.goto` for it, and paths like `page.goto("/settings")` go to whichever version is being filmed.

Add `--phone status-phone.mp4` to compare the two on a phone as well.

## Staying in step

The two versions take different times to do the same thing. Lens lines them up at every action in the script, and whichever is ready first waits for the other.

Both sides share one camera, so the same spot of the page is in the same spot of the picture. If your change moved things so far apart that this would leave the old version's part out of view, each side gets its own camera.

## Steps the old version doesn't have

A new feature isn't in the old version, so the script would fail there. `before` is `true` while the old version is being filmed:

```js
export default async ({ page, caption, before }) => {
  await page.getByRole("link", { name: "Invoice 1042" }).click()
  if (before) return

  caption("Invoices can be sent again")
  await page.getByRole("button", { name: "Send again" }).click()
}
```

The old version holds still while the new one does what only it can.

## Two versions that can't run at once

Film each one when it is running, and put them together after:

```sh
git switch main && npm run dev &    # then, once it is up
lens film status.js --url http://localhost:3000 --keep before/

git switch my-branch                # and restart the server
lens film status.js --url http://localhost:3000 --keep after/

lens diff before/take.json after/take.json -o status.mp4
```

Use the same script for both, because Lens matches steps by their place in the file.

## Adding it to the pull request

Drag the `.mp4` into the description on GitHub, and it plays in place. GitHub has no command for uploading a video. From a script or an agent, write a `.webp` instead, push it to a branch of its own, and use it as an image:

```md
![Before and after](https://github.com/you/app/blob/media/status.webp?raw=true)
```

`--fps 30` makes a `.webp` or `.gif` about half as large.
