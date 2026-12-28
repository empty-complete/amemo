import { expect, test } from "@playwright/test";
import { openColumn } from "./frame";

// The whole path of a research in the talk: a wish in words → the card with the words that will leave → one press → the
// answer → confirm. Nothing is sent before the press, and one confirmation saves one record.
test("a literature review goes from its card to one confirmed atom", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.fetch;
    const calls: string[] = [];
    (window as unknown as { researchCalls: string[] }).researchCalls = calls;
    const thread = "0193b7c2-0000-7000-8000-0000000000c1";
    const job = "0193b7c2-0000-7000-8000-0000000000c2";
    const offer = "0193b7c2-0000-7000-8000-0000000000c3";
    const atom = "0193b7c2-0000-7000-8000-0000000000c4";
    const topic = "Что результат MLP говорит о восприятии?";
    const at = new Date().toISOString();
    const talk = { id: thread, title: topic, created_at: at, updated_at: at };
    // what he has understood of the words: a review of articles, and it waits for a press
    const wish = {
      id: "0193b7c2-0000-7000-8000-0000000000c6",
      question: `Сделай обзор статей: ${topic}`,
      answer: "Искать статьи?",
      created_at: at,
      answered_at: at,
      sources: [],
      task: "ask",
      thread,
      followups: [],
      offer: {
        id: "0193b7c2-0000-7000-8000-0000000000c7",
        how: "literature",
        title: "",
        text: topic,
        links: [],
        crystal: null,
        folder: null,
        record: null,
        state: "offered",
      },
    };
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
          message: topic,
          created_at: at,
          answered_at: at,
          job: {
            id: job,
            intent: "research",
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
    const decided = "/api/v1/catalyst/research/decisions";
    const replies: Record<string, unknown> = {
      "/api/v1/catalyst/research/offers": {
        id: offer,
        fingerprint: "f1",
        status: "offered",
        topic,
        words: "MLP perception",
        url: "",
        dynamic: false,
        cost: 0,
        action: "literature_review",
        sources: [],
        documents: [],
      },
      [decided]: { id: job, thread, state: "queued", version: 1 },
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
    const reads: Record<string, unknown> = {
      "/api/v1/chat/threads/linker": { threads: [talk] },
      "/api/v1/chat/conversations/linker": { thread: talk, turns: [wish], unanswered: [] },
    };
    const known: Record<string, Record<string, unknown>> = { GET: reads, POST: replies };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      const method = (input instanceof Request ? input.method : init?.method) ?? "GET";
      const read = url.pathname.endsWith(`/dialogue/threads/${thread}`);
      if (method === "POST" && !read && url.pathname.startsWith("/api/v1/catalyst/"))
        calls.push(url.pathname);
      if (method === "PATCH" && url.pathname.endsWith(`/turns/${wish.id}/note`))
        return Promise.resolve(Response.json({ ...wish, offer: { ...wish.offer, state: "left" } }));
      // the work stands in the talk once it has been begun
      const reply = read && !calls.includes(decided) ? { items: [] } : known[method]?.[url.pathname];
      return reply === undefined ? real(input, init) : Promise.resolve(Response.json(reply));
    };
  });
  const calls = () => page.evaluate(() => (window as unknown as { researchCalls: string[] }).researchCalls);
  await page.goto("./");
  await (await openColumn(page)).locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel");
  const card = panel.getByRole("region", { name: "Обзор литературы" });
  // the question is taken from the words of the person, and the words that will leave stand in sight
  await expect(card.getByLabel("Вопрос")).toHaveValue("Что результат MLP говорит о восприятии?");
  await card.getByLabel("Слова, которые уйдут в Europe PMC").fill("MLP perception");
  expect(await calls()).toEqual([]);
  await card.getByRole("button", { name: "Найти" }).click();
  await expect(card).toHaveCount(0);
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
  await panel.getByRole("button", { name: "Новая запись" }).click();
  await expect(panel.locator("ins")).toContainText("Perception in the MLP.");
  await panel.getByRole("button", { name: "Подтвердить запись" }).click();
  await expect(panel.getByRole("link", { name: "Открыть запись" })).toBeVisible();
  const made = await calls();
  expect(made.filter((p) => p.endsWith("/confirm"))).toHaveLength(1);
  expect(made.filter((p) => p.endsWith("/research/decisions"))).toHaveLength(1);
});
