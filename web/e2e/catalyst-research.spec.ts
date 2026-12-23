import { expect, test } from "@playwright/test";

// The whole consent path of a research in the chat: offer → preview → proposal → confirm. Nothing is sent
// before the person allows it, and one confirmation saves one atom.
test("a literature review goes from the offer to one confirmed atom", async ({ page, isMobile }) => {
  await page.addInitScript(() => {
    const real = window.fetch;
    const calls: string[] = [];
    (window as unknown as { researchCalls: string[] }).researchCalls = calls;
    const thread = "0193b7c2-0000-7000-8000-0000000000c1";
    const job = "0193b7c2-0000-7000-8000-0000000000c2";
    const offer = "0193b7c2-0000-7000-8000-0000000000c3";
    const atom = "0193b7c2-0000-7000-8000-0000000000c4";
    const cite = {
      url: "https://doi.org/10.1234/perception",
      text: "Perception in the MLP.",
      author: "D. Author",
    };
    const step = (name: string, role: string, result: unknown) => ({
      step: name,
      role,
      attempt_id: crypto.randomUUID(),
      attempt: 1,
      state: "completed",
      result,
      reason: null,
      connection: { id: "local", client: "local", model: null, effort: null },
      observed_model: null,
      usage: { calls: 0, cost: 0, tokens: 0 },
    });
    const history = {
      items: [
        {
          message: "/literature_review Что результат MLP говорит о восприятии?",
          job: {
            id: job,
            state: "completed",
            version: 4,
            proposal: null,
            steps: [
              step("literature", "researcher", { bibliography: [cite] }),
              step("review", "reviewer", {
                findings: [
                  {
                    research: true,
                    citations: [{ ...cite, quote: "Perception in the MLP." }],
                    kind: "hypothesis",
                    claim: "MLP — аналогия для предсказательного восприятия.",
                    status: "provisional",
                    alternative: "Общие условия обучения.",
                    limitations: "Один эксперимент.",
                    action: "compare",
                    evidence: [],
                    unverified: false,
                  },
                ],
              }),
            ],
          },
        },
      ],
    };
    const replies: Record<string, unknown> = {
      "/api/v1/catalyst/research/offers": {
        id: offer,
        fingerprint: "f1",
        status: "offered",
        topic: "Что результат MLP говорит о восприятии?",
        words: "MLP perception",
        url: "",
        dynamic: false,
        cost: 0,
        action: "literature_review",
        sources: [],
        documents: [],
      },
      "/api/v1/catalyst/research/decisions": { id: job, thread, state: "queued", version: 1 },
      [`/api/v1/catalyst/dialogue/threads/${thread}`]: history,
      [`/api/v1/catalyst/dialogue/${job}/proposal`]: {
        id: "0193b7c2-0000-7000-8000-0000000000c5",
        fingerprint: "p1",
        kind: "literature_review",
        destination: "0193b000-0000-7000-8000-000000000001",
        author: { role: "reviewer", model: null },
        dependencies: [],
        before: "",
        after: "MLP — аналогия для предсказательного восприятия. “Perception in the MLP.”",
      },
      [`/api/v1/catalyst/dialogue/${job}/confirm`]: { atom, revision: atom },
    };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      const method = (input instanceof Request ? input.method : init?.method) ?? "GET";
      if (method === "POST" && url.pathname.startsWith("/api/v1/catalyst/")) calls.push(url.pathname);
      const reply = method === "POST" ? replies[url.pathname] : undefined;
      return reply === undefined ? real(input, init) : Promise.resolve(Response.json(reply));
    };
  });
  const calls = () => page.evaluate(() => (window as unknown as { researchCalls: string[] }).researchCalls);
  await page.goto("./");
  // a phone keeps the column, and with it the Catalyst button, behind «Меню»
  if (isMobile) await page.getByRole("button", { name: "Меню", exact: true }).click();
  await page.locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel");
  // research does not need a connected chat model: the composer with a chosen context is enough
  await panel.getByRole("button", { name: "Начать запрос с выбором контекста" }).click();
  await panel.getByRole("textbox").last().fill("/literature_review Что результат MLP говорит о восприятии?");
  const card = panel.getByRole("region", { name: "Исследование" });
  await card.getByRole("button", { name: "Литературный обзор" }).click();
  await card.getByLabel("Слова для отправки в Europe PMC (необязательно)").fill("MLP perception");
  await card.getByRole("button", { name: "Предпросмотр" }).click();
  // the offer: what would be sent, the budget, and the decisions; nothing has started yet
  await expect(card.getByText("MLP perception")).toBeVisible();
  await expect(card.getByText("Лимит расходов · 0 центов США")).toBeVisible();
  expect(await calls()).toEqual(["/api/v1/catalyst/research/offers"]);
  await card.getByRole("button", { name: "Разрешить это исследование" }).click();
  // the result: the source the browser read and one finding to save
  await expect(
    panel.getByRole("paragraph").filter({ hasText: "MLP — аналогия для предсказательного восприятия." }),
  ).toBeVisible();
  await expect(
    panel
      .getByRole("complementary", { name: "Просмотр источников исследования" })
      .first()
      .getByRole("link")
      .first(),
  ).toHaveAttribute("href", "https://doi.org/10.1234/perception");
  // the panel scrolls like a chat: plain clicks reach the actions, no keyboard workaround
  await panel.getByRole("button", { name: "Действия с выводом" }).click();
  await panel.getByRole("button", { name: "Предпросмотр нового атома" }).click();
  await expect(panel.locator("ins")).toContainText("Perception in the MLP.");
  await panel.getByRole("button", { name: "Подтвердить запись" }).click();
  await expect(panel.getByRole("link", { name: "Открыть сохранённый атом" })).toBeVisible();
  const made = await calls();
  expect(made.filter((p) => p.endsWith("/confirm"))).toHaveLength(1);
  expect(made.filter((p) => p.endsWith("/research/decisions"))).toHaveLength(1);
});
