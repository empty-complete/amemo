import { expect, test } from "@playwright/test";

test("Catalyst answers with a link to his source, writes a thought down, groups the records and counts them", async ({
  page,
}) => {
  await page.goto("./");
  // a retry starts from the same disconnected keeper as the first attempt: the person cookie first (as the page
  // takes it from /session), else the reset is refused as a model's request and the keeper stays connected
  const own = { "Sec-Fetch-Site": "same-origin" };
  expect((await page.request.get("/api/v1/session", { headers: own })).ok()).toBe(true);
  for (const slot of ["linker", "reviewer"]) {
    const reset = await page.request.put("/api/v1/chat/agents", {
      data: { slot, profile: null },
      headers: own,
    });
    expect(reset.ok(), await reset.text()).toBe(true);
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
  await expect(bar.getByRole("button", { name: "Каталист выключен" })).toBeVisible();
  await expect(bar.locator(".sbar__state")).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Разделы" })
    .getByRole("button", { name: "Каталист", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "Каталист", exact: true });
  await expect(panel).toContainText("Каталист выключен");
  await panel.getByRole("button", { name: "Включить" }).click();
  await expect(panel.getByRole("textbox", { name: "Ваш вопрос" })).toBeVisible();
  await bar.getByRole("button", { name: /^Каталист/ }).click();
  await page
    .getByRole("dialog", { name: "Каталист" })
    .getByRole("button", { name: /^Модель/ })
    .click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: /Отвечает/ }).click();
  await page.getByRole("option", { name: "OpenAI" }).click();
  // the service asks the program for its models and tries the first one: the row comes with it
  const model = settings.getByRole("button", { name: /Модель/ });
  await expect(model).toContainText("GPT-5.5 Codex");
  // Escape must start inside the dialog, where a person's focus would be
  await model.focus();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await bar.getByRole("button", { name: /^Каталист/ }).click();
  const keeper = page.getByRole("dialog", { name: "Каталист" });
  await expect(keeper.getByRole("button", { name: /Модель.*GPT-5\.5 Codex/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(keeper).toHaveCount(0);

  // the record he rests on is a link on the words of the answer
  const input = panel.getByRole("textbox", { name: "Ваш вопрос" });
  const ask = async (question: string) => {
    await input.fill(question);
    await input.press("Enter");
  };
  await ask("Где мой камертон?");
  // a retry begins in the talk the first attempt left open
  await expect(panel.getByRole("article", { name: "Вы" }).last()).toContainText("Где мой камертон?");
  const source = panel.getByRole("article", { name: "Каталист" }).last().getByRole("link").first();
  await expect(source).toBeVisible();
  expect(decodeURIComponent((await source.getAttribute("href")) ?? "")).toContain(ref);
  await expect(panel).toContainText("Нашёл:");
  const wide = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await source.click();
  await expect(page).toHaveURL(new RegExp(ref.split(":")[1]));
  await expect(page.getByRole("main").getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.goBack();
  await expect(panel).toBeVisible();
  await ask("Обсудим дальше?");
  await expect(panel).toContainText("Предыдущий ответ: Нашёл:");
  if (wide) await page.setViewportSize(wide);

  // a thought out of the talk waits on its card: the arrow writes it, and one press takes it back
  await ask("Зафиксируй это.");
  const card = panel.getByRole("region", { name: "Новая запись" });
  const name = card.getByRole("textbox", { name: "Название" });
  await expect(name).toHaveValue("Место камертона");
  await expect(card.getByRole("link", { name: title })).toBeVisible();
  await card.getByRole("button", { name: "Записать", exact: true }).click();
  await expect(card).toContainText("Записано в «");
  const note = await card.getByRole("link", { name: "Место камертона" }).getAttribute("href");
  const written = new URL(note ?? "", page.url()).pathname.split("/").at(-1);
  const record = async () => (await page.request.get(`/api/v1/records/${written}`)).json();
  expect(await record()).toMatchObject({ helped: true });
  await card.getByRole("button", { name: "Отменить" }).click();
  await expect(name).toHaveValue("Место камертона");
  expect((await record()).status).toBe("deprecated");
  await card.getByRole("button", { name: "Не записывать" }).click();
  await expect(panel.getByRole("button", { name: "Вернуть" })).toBeVisible();
  await expect(card).toHaveCount(0);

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
  // the two are linked: he proposes them as a group, and nothing is made before the press
  await panel.getByRole("button", { name: "Новый разговор" }).click();
  await ask("Как сгруппировать мои недавние записи?");
  await expect(panel).toContainText("Предложение о группировке");
  const proposal = panel.getByRole("region", { name: "Предложенная группа" });
  await expect(proposal.getByRole("link", { name: "Проверка инструмента" })).toBeVisible();
  await proposal.getByRole("button", { name: "Создать группу" }).click();
  const made = proposal.getByRole("link", { name: "Группа создана" });
  await expect(made).toBeVisible();
  const mid = new URL((await made.getAttribute("href")) ?? "", page.url()).searchParams.get("molecule");
  const molecule = async () => (await page.request.get(`/api/v1/molecules/${mid}`)).json();
  expect((await molecule()).members.map((m: { ref: string }) => m.ref).sort()).toEqual(
    [ref, savedCompanion.records[0].ref].sort(),
  );
  await proposal.getByRole("button", { name: "Отменить" }).click();
  await expect(proposal).toContainText("Группа убрана");
  expect((await molecule()).state).toBe("dissolved");

  const base = await (await page.request.get("/api/v1/base")).json();
  await panel.getByRole("button", { name: "Новый разговор" }).click();
  // the counts take milliseconds, so the service's «statistics» stage is too short to be seen by polling: the test
  // holds the question and shows the bar that stage from the service's own answer, then lets the question go
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route("**/api/v1/chat/conversations/linker", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.route("**/api/v1/chat/agents", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, activity: { state: "statistics", reason: null } } });
  });
  await ask("Сколько у меня записей и связей?");
  const figure = bar.getByRole("button", { name: /^Каталист/ });
  await expect(figure).toHaveAccessibleName("Каталист: Думает");
  await page.unroute("**/api/v1/chat/agents");
  // the held route stays until the answer is in: unroute now would hand the waiting request over twice
  release();
  const count = (row: RegExp) => panel.getByRole("row", { name: row }).getByRole("cell");
  await expect(count(/^Записи/)).toHaveText(base.counts.atoms.toLocaleString("ru"));
  await expect(count(/^Связи/)).toHaveText(base.counts.links.toLocaleString("ru"));
  await page.unroute("**/api/v1/chat/conversations/linker");
  await expect(figure).toHaveAccessibleName("Каталист");

  // the talks are kept: the first one is opened from the name, and it goes for good once it cannot be taken back
  const talks = async () =>
    (await (await page.request.get("/api/v1/chat/threads/linker")).json()).threads.length;
  const all = await talks();
  await panel.getByRole("button", { name: /^Разговоры\./ }).click();
  await page.getByRole("menuitemradio", { name: /^Где мой камертон\?/ }).click();
  await expect(panel).toContainText("Предыдущий ответ: Нашёл:");
  await panel.getByRole("button", { name: /^Разговоры\. Открыт: Где мой камертон/ }).click();
  await page.getByRole("menuitem", { name: /^Удалить/ }).click();
  await expect(page.getByText("Разговор удалён")).toBeVisible();
  await expect(panel).not.toContainText("Нашёл:");
  await expect.poll(talks, { timeout: 20_000 }).toBe(all - 1);

  // a pass over the base is begun from the status bar
  const maintenance = async () => (await page.request.get("/api/v1/maintenance")).json();
  const last = (await maintenance()).last_run?.finished_at;
  await figure.click();
  await keeper.getByRole("button", { name: "Запустить" }).click();
  await expect
    .poll(
      async () => {
        const { last_run: run } = await maintenance();
        return run?.finished_at === last ? null : run?.result;
      },
      { timeout: 30_000 },
    )
    .toBe("done");
  const pass = await maintenance();
  // связыватель ничего не предложил, поэтому рецензент не запускается: модель зря не тратится. Записи с источником
  // Каталист сверяет с документами сам: стадия verifier идёт первой
  expect(pass.runs.map((r: { role: string }) => r.role)).toEqual(["verifier", "linker"]);
  expect(pass.publication.enabled).toBe(true);
  expect(pass.executors.reviewer.source).toBe("keeper");
  for (const slot of ["linker", "reviewer"]) {
    await page.request.put("/api/v1/chat/agents", { data: { slot, profile: null } });
  }
  await page.request.post(`/api/v1/changesets/${savedCompanion.changeset_id}/revert`, { data: {} });
  await page.request.post(`/api/v1/changesets/${saved.changeset_id}/revert`, { data: {} });
});
