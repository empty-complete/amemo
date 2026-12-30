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

  // Two cloud cards, no ordinary records. One has an edit to send, the other has an equal independent copy.
  async "lit32-documents-only"(page) {
    const { lines, line, expand, initial, latest, path } = await team.summary(page, { cardsOnly: true });
    const press = async (button, body, target = path) => {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === target),
        button.press("Enter"),
      ]);
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual(body);
      return response.json();
    };
    await expand();
    const changed = line(t("team.docs_cloud.changed", { count: 1 }));
    const send = changed.getByRole("button", { name: t("team.docs_cloud.do.send"), exact: true });
    const pair = lines.getByRole("button", { name: t("versions.summary.pair"), exact: true });
    const undo = lines.getByRole("button", { name: t("versions.act.undo"), exact: true });
    await changed.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(pair).toBeInViewport({ ratio: 1 });
    await shot(page, "lit32-documents-only");

    const paired = await press(pair, { action: "pair_equal", stamp: initial.stamp });
    expect(paired.pairing).toBeTruthy();
    await expect(line(t("versions.title"))).toHaveCount(0);
    expect(latest()).toMatchObject({ total: 0, shared: 0, counts: { equal: 0 }, documents: { changed: 1 } });
    const result = lines
      .getByRole("status")
      .filter({ hasText: t("versions.summary.done_pair_equal", { count: 1 }) });
    await expect(result).toBeVisible();
    await expect(send).toBeEnabled();
    await expect(undo).toBeEnabled();
    await changed.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(undo).toBeInViewport({ ratio: 1 });
    await shot(page, "lit32-documents-paired");

    await press(send, { action: "send_cards" });
    await expect(changed).toHaveCount(0);
    const empty = latest();
    expect(empty).toMatchObject({ total: 0, shared: 0, last: null });
    expect(Object.values(empty.counts).every((n) => n === 0)).toBe(true);
    expect(empty.documents).toEqual({ changed: 0, newer: 0, look: 0 });
    await expect(line(t("versions.title"))).toHaveCount(0);
    const sent = lines.getByRole("status").filter({ hasText: t("team.docs_cloud.sent", { count: 1 }) });
    await undo.focus();
    await expect(undo).toBeFocused();
    await expect(undo).toBeEnabled();
    await expect(undo).toBeInViewport({ ratio: 1 });
    await expect(result).toBeInViewport({ ratio: 1 });
    await expect(sent).toBeInViewport({ ratio: 1 });
    await shot(page, "lit32-documents-done");

    await press(undo, { pairing: paired.pairing }, "/api/v1/versions/undo");
    await expect(undo).toHaveCount(0);
    await expect(pair).toBeEnabled();
    await expect(sent).toBeVisible();
    await expect(lines.getByRole("alert")).toHaveText(t("versions.done.undone"));
    expect(latest()).toMatchObject({ total: 0, shared: 0, counts: { equal: 1 }, documents: { changed: 0 } });
  },
});
