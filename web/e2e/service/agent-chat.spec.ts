import { expect, test } from "@playwright/test";

test("a single keeper retrieves an exact source, suggests groups, and reports a saved snapshot of vault counts", async ({
  page,
}) => {
  await page.goto("./");
  const field = page.locator("textarea[data-home-input]");
  const text = "Камертон лежит в зелёной коробке.";
  await field.fill(text);
  const added = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/submit") && r.request().method() === "POST",
  );
  await field.press("Control+Enter");
  const saved = await (await added).json();
  const ref = saved.records[0].ref;
  const bar = page.locator(".keeper-status");
  await expect(bar).toContainText("Агент не подключён");
  await bar.getByRole("button").click();
  const panel = page.getByRole("region", { name: "Хранитель", exact: true });
  await panel.getByRole("button", { name: "Подключить агента" }).click();
  const settings = page.getByRole("dialog");
  const first = settings.getByRole("group", { name: /Личный агент/ });
  await first.getByRole("combobox").selectOption("codex");
  await first.getByRole("checkbox").uncheck(); // chat is independent of the OS schedule
  await first.getByRole("button", { name: "Подключить агента" }).click();
  await expect(first.getByRole("button", { name: "Отключить" })).toBeVisible();
  await expect(bar).toContainText("Codex");
  await expect(bar).not.toContainText("Claude");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const input = panel.getByRole("textbox", { name: "Спросить о своём хранилище…" });
  await input.fill("Где мой камертон?");
  await input.press("Enter");
  const source = panel.getByRole("link").first();
  await expect(source).toBeVisible();
  expect(decodeURIComponent((await source.getAttribute("href")) ?? "")).toContain(ref);
  await expect(panel).toContainText("Нашёл:");
  await page.setViewportSize({ width: 390, height: 844 });
  await source.click();
  await expect(page).toHaveURL(new RegExp(ref.split(":")[1]));
  await expect(page.getByRole("main").getByRole("heading", { name: text, exact: true })).toBeVisible();
  await page.goBack();
  await expect(panel).toBeVisible();
  await input.fill("Обсудим дальше?");
  await input.press("Enter");
  await expect(panel).toContainText("Предыдущий ответ: Нашёл:");
  await panel.getByRole("button", { name: "Предложить группы" }).click();
  await expect(panel).toContainText("Предложение о группировке");
  const base = await (await page.request.get("/api/v1/base")).json();
  await panel.getByRole("button", { name: "Статистика хранилища" }).click();
  await expect(bar).toContainText("Изучает статистику");
  const totals = panel.locator(".keeper-counts");
  await expect(totals.locator("div").filter({ hasText: "Атомы" }).locator("dd")).toHaveText(
    String(base.counts.atoms),
  );
  await expect(totals.locator("div").filter({ hasText: "Действующие связи" }).locator("dd")).toHaveText(
    String(base.counts.links),
  );
  await expect(bar).toContainText("Свободен");
  await panel.getByRole("button", { name: "Очистить переписку" }).click();
  await panel.getByRole("button", { name: "Очистить переписку" }).click();
  await expect(panel).not.toContainText("Где мой камертон?");
  await panel.getByRole("button", { name: "Запустить обход" }).click();
  await expect(panel).toContainText("Обход запрошен");
  const maintenance = async () => (await page.request.get("/api/v1/maintenance")).json();
  await expect.poll(async () => (await maintenance()).last_run?.result, { timeout: 30_000 }).toBe("done");
  const pass = await maintenance();
  expect(pass.runs.map((r: { role: string }) => r.role)).toEqual(["linker"]);
  expect(pass.publication.enabled).toBe(false);
  for (const slot of ["linker", "reviewer"]) {
    await page.request.put("/api/v1/chat/agents", { data: { slot, profile: null } });
  }
  await page.request.post(`/api/v1/changesets/${saved.changeset_id}/revert`, { data: {} });
});
