import { expect, test } from "@playwright/test";
import { brokenLines } from "../tools/ui-review-lines";

test("review sees wrapped labels and lone characters across inline tags", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1100 });
  const long = "First words carry on to the next line and further";
  await page.setContent(`
    <!doctype html>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body { margin: 0; font: 16px/20px monospace }
      .cell { display: block; font: inherit; margin: 0; padding: 0; border: 0; width: 6ch }
    </style>
    <div class="cell settings__label">First name</div>
    <button class="cell"><span>Two</span> <span>words</span></button>
    <div class="cell" role="tab">Some tab</div>
    <div class="cell" role="columnheader">Some head</div>
    <div class="cell" role="menuitem">${long}</div>
    <p class="cell">Reset <strong>h</strong></p>
    <div class="cell" style="white-space:pre-line">Clear\n!</div>
    <button class="cell"><span>On</span> <b>it</b></button>
    <button class="cell" style="visibility:hidden">Not shown</button>
    <p class="cell">Reset 10</p>
    <button class="cell" data-lines="2">Read more</button>
    <button class="cell"><span class="rec__title">Some title</span></button>
    <p class="cell prose">Words x</p>
    <blockquote class="cell">Quote !</blockquote>
    <button class="cell"><span class="capture-file-name">My file</span></button>
  `);

  const context = { scene: "sample", theme: "dark" };
  const result = await page.evaluate(brokenLines, context);
  const start = long.slice(0, 40);
  const texts = ["First name", "Two words", "Some tab", "Some head", start, "Reset h", "Clear !"];
  expect(result).toEqual(texts.map((text) => ({ ...context, width: 390, text })));
});
