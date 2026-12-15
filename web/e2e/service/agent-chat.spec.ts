import { expect, test } from "@playwright/test";

test("a single keeper retrieves an exact source, suggests groups, and reports a saved snapshot of vault counts", async ({
  page,
}) => {
  await page.goto("./");
  // a retry starts from the same disconnected keeper as the first attempt
  for (const slot of ["linker", "reviewer"]) {
    await page.request.put("/api/v1/chat/agents", { data: { slot, profile: null } });
  }
  await page.reload();
  const field = page.locator("textarea[data-home-input]");
  const text = "Камертон лежит в зелёной коробке.";
  // the capture title is the first sentence without its period (write/title.ts)
  const title = "Камертон лежит в зелёной коробке";
  await field.fill(text);
  const added = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/submit") && r.request().method() === "POST",
  );
  await field.press("Control+Enter");
  const saved = await (await added).json();
  const ref = saved.records[0].ref;
  const bar = page.locator(".keeper-status");
  await expect(bar).toContainText("Агент не подключён");
  await expect(bar.getByRole("button", { name: /^Каталист: Агент не подключён/ })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Разделы" })
    .getByRole("button", { name: "Катализ", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "Катализ", exact: true });
  await panel.getByRole("button", { name: "Подключить модель" }).click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: /Провайдер/ }).click();
  await page.getByRole("option", { name: "OpenAI" }).click();
  const model = settings.getByRole("button", { name: /Модель/ });
  await model.click();
  await page.getByRole("option", { name: /GPT-5\.5 Codex/ }).click();
  await expect(model).toContainText("gpt-5.5-codex");
  await expect(bar.getByRole("button", { name: /^Модель Каталиста: OpenAI/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Модель Каталиста: Claude/ })).toHaveCount(0);
  // Escape must start inside the dialog, where a person's focus would be
  await model.focus();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const input = panel.getByRole("textbox", { name: "Спросите о своих записях" });
  await input.fill("Где мой камертон?");
  await input.press("Enter");
  const source = panel.getByRole("link").first();
  await expect(source).toBeVisible();
  expect(decodeURIComponent((await source.getAttribute("href")) ?? "")).toContain(ref);
  await expect(panel).toContainText("Нашёл:");
  await page.setViewportSize({ width: 390, height: 844 });
  await source.click();
  await expect(page).toHaveURL(new RegExp(ref.split(":")[1]));
  await expect(page.getByRole("main").getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.goBack();
  await expect(panel).toBeVisible();
  await input.fill("Обсудим дальше?");
  await input.press("Enter");
  await expect(panel).toContainText("Предыдущий ответ: Нашёл:");
  const companion = await page.request.post("/api/v1/submit", {
    data: {
      proposals: [
        {
          target: "atom",
          payload: {
            ref: "@check",
            kind: "note",
            basis: "author",
            label: { ru: "Проверка инструмента" },
            body: { ru: "Перед уроком проверить настройку." },
            summary_plain: { ru: "Проверка перед уроком" },
          },
        },
      ],
      links: [{ rel: "see_also", src: ref, dst: "@check" }],
    },
  });
  expect(companion.status(), await companion.text()).toBe(200);
  const savedCompanion = await companion.json();
  // группы и числа — первые вопросы нового чата (служба выбирает их по состоянию кристалла)
  await panel.getByRole("button", { name: "Новый чат" }).click();
  await panel.getByRole("button", { name: "Как сгруппировать мои недавние записи?" }).click();
  await expect(panel).toContainText("Предложение о группировке");
  const proposal = panel.getByRole("region", { name: "Предложенная группа" });
  await expect(proposal.getByRole("link", { name: "Проверка инструмента" })).toBeVisible();
  await proposal.getByRole("button", { name: "Рассмотреть группу" }).click();
  await proposal.getByRole("button", { name: "Отмена" }).click();
  await expect(proposal.getByText("Группа создана.")).toHaveCount(0);
  await proposal.getByRole("button", { name: "Рассмотреть группу" }).click();
  await proposal.getByRole("button", { name: "Создать группу" }).click();
  const open = proposal.getByRole("link", { name: "Показать группу на карте" });
  await expect(open).toBeVisible();
  const mid = new URL((await open.getAttribute("href")) ?? "", page.url()).searchParams.get("molecule");
  const molecule = await (await page.request.get(`/api/v1/molecules/${mid}`)).json();
  expect(molecule.members.map((m: { ref: string }) => m.ref).sort()).toEqual(
    [ref, savedCompanion.records[0].ref].sort(),
  );
  const base = await (await page.request.get("/api/v1/base")).json();
  await panel.getByRole("button", { name: "Новый чат" }).click();
  await panel.getByRole("button", { name: "Сколько у меня записей и связей?" }).click();
  await expect(bar).toContainText("Изучает статистику");
  const totals = panel.locator(".keeper-counts");
  await expect(
    totals
      .locator("div")
      .filter({ has: page.locator("dt", { hasText: /^Атомы/ }) })
      .locator("dd"),
  ).toHaveText(String(base.counts.atoms));
  await expect(
    totals
      .locator("div")
      .filter({ has: page.locator("dt", { hasText: /^Связи/ }) })
      .locator("dd"),
  ).toHaveText(String(base.counts.links));
  await expect(bar).toContainText("Свободен");
  // чаты сохранены: первый открывается из списка, удаление спрашивает один раз
  await panel.getByRole("button", { name: "Чаты" }).click();
  const chats = panel.getByRole("list", { name: "Чаты" });
  await expect(chats.getByRole("listitem")).toHaveCount(3);
  const first = chats.getByRole("listitem").filter({ hasText: "Где мой камертон?" });
  await first.hover();
  await first.getByRole("button", { name: "Удалить" }).click();
  await chats
    .getByRole("group", { name: "Удалить этот чат?" })
    .getByRole("button", { name: "Удалить" })
    .click();
  await expect(chats.getByRole("listitem")).toHaveCount(2);
  await panel.getByRole("button", { name: "Новый чат" }).click();
  await expect(panel).not.toContainText("Где мой камертон?");
  await panel.getByRole("button", { name: "Найти и проверить связи" }).click();
  // запрошенный проход виден сразу и до конца, затем — строка итога
  await expect(panel.getByText(/Каталист (ищет|проверяет)|Поиск закончен/).first()).toBeVisible();
  await expect(panel.getByText(/Поиск закончен/)).toBeVisible({ timeout: 30_000 });
  const maintenance = async () => (await page.request.get("/api/v1/maintenance")).json();
  await expect.poll(async () => (await maintenance()).last_run?.result, { timeout: 30_000 }).toBe("done");
  const pass = await maintenance();
  // образец держит открытую очередь проверки: после связей Каталист разбирает её (стадия verifier)
  expect([...new Set(pass.runs.map((r: { role: string }) => r.role))].sort()).toEqual([
    "linker",
    "reviewer",
    "verifier",
  ]);
  expect(pass.publication.enabled).toBe(true);
  expect(pass.executors.reviewer.source).toBe("keeper");
  for (const slot of ["linker", "reviewer"]) {
    await page.request.put("/api/v1/chat/agents", { data: { slot, profile: null } });
  }
  await page.request.post(`/api/v1/molecules/${mid}/dissolve`, { data: { version: 1, reason: "E2E" } });
  await page.request.post(`/api/v1/changesets/${savedCompanion.changeset_id}/revert`, { data: {} });
  await page.request.post(`/api/v1/changesets/${saved.changeset_id}/revert`, { data: {} });
});
