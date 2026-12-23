import type { Demo } from "../../recorder/recorder.ts"

export default async ({ page, caption }: Demo) => {
  await page.goto(new URL("index.html", import.meta.url).href)

  caption("Search narrows as you type")
  await page.getByPlaceholder("Search issues").fill("coupon")
  await page.getByRole("button", { name: "Issue 318" }).click()

  caption("Change status in place")
  await page.getByRole("button", { name: "Status" }).click()
  await page.getByRole("menuitem", { name: "In progress" }).click()

  caption("Talk it through with your team")
  await page.getByPlaceholder("Leave a comment").fill("The discount is applied before the gift card. Fix is up for review.")
  await page.getByRole("button", { name: "Comment" }).click()
}
