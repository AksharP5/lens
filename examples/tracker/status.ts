// One change to the example app, for a pull request:
//
//   app=file://$PWD/examples/tracker/index.html
//   lens film examples/tracker/status.ts --before "$app?v=1" --url "$app" -o status.mp4
import type { Demo } from "../../recorder/recorder.ts"

export default async ({ page, caption }: Demo) => {
  await page.getByRole("button", { name: "Issue 318" }).click()
  caption("A status has a color, and changing it leaves a note")
  await page.getByRole("button", { name: "Status" }).click()
  await page.getByRole("menuitem", { name: "In progress" }).click()
}
