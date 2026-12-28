// lit-16. An agent asks for a file outside the documents folder.
import { newsScene } from "../news-scenes.mjs";

export default ({ open, shot }) => ({
  async "lit16-request"(page) {
    await newsScene(page, "file");
    await open(page, "/ui/news");
    await page.locator('[data-question^="file:"] .need-actions').waitFor();
    await shot(page, "lit16-request");
  },
});
