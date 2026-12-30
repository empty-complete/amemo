// lit-32. The cloud crystal summary shows «Документы изменены у вас: 300» with «Отправить»,
// «Документы новее в кристалле: 12» with «Обновить» and «Документы, нужно посмотреть: 3» with «Показать».
import { expect } from "@playwright/test";

export default ({ shot, team, t, phone }) => ({
  async "lit32-summary"(page) {
    const { expand, top, line, lines, initial } = await team.summary(page);
    await expand();
    const documents = initial.documents;
    const actions = [
      ["changed", "send"],
      ["newer", "update"],
      ["look", "show"],
    ].map(([part, action]) => {
      const label = t(`team.docs_cloud.${part}`, { count: documents[part] });
      const row = line(label);
      const button = row.getByRole("button", { name: t(`team.docs_cloud.do.${action}`), exact: true });
      return { label, row, button };
    });
    const [changed, newer, look] = actions;
    const size = page.viewportSize();
    try {
      for (const width of [size.width, phone ? 360 : 1024]) {
        const suffix = width === size.width ? "" : `-${width}`;
        if (suffix) await page.setViewportSize({ width, height: size.height });
        await top();
        await shot(page, `lit32-summary${suffix}`, { width });

        await newer.row.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await changed.button.focus();
        for (const action of actions) {
          if (action !== changed) await page.keyboard.press("Tab");
          await expect(action.button).toBeFocused();
          await expect(action.button).toBeEnabled();
        }
        // Check the three rows together, after focus has moved and any automatic scrolling has finished.
        for (const { row, button } of actions) {
          await expect(row).toBeInViewport({ ratio: 1 });
          await expect(button).toBeInViewport({ ratio: 1 });
        }
        await shot(page, `lit32-summary-documents${suffix}`, { width });
      }
      await look.button.press("Enter");
      const list = lines.getByRole("list", { name: look.label });
      await expect(list.getByRole("link")).toHaveCount(documents.look);
      for (const card of documents.look_cards) {
        await expect(list.getByRole("link", { name: card.label, exact: true })).toBeVisible();
      }
    } finally {
      await page.setViewportSize(size);
    }
  },
});
