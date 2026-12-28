import { expect, test } from "@playwright/test";
import { openColumn } from "./frame";

// The panel of Catalyst while he is not connected: the head on top, the way to sign in at the bottom and one scrolling
// list between them. A long talk must be reachable with the mouse wheel, and its last button with a plain click.
test("a long answer without a chat model scrolls, its last button takes a click", async ({
  page,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1024, height: 720 });
  await page.addInitScript(() => {
    const real = window.fetch;
    const thread = "0193b7c2-0000-7000-8000-0000000000d1";
    const long =
      "Почему мачта метеостанции качается после сильного ветра и что об этом говорят мои записи? ".repeat(6);
    const item = (n: number) => ({
      message: `${n}. ${long}`,
      job: {
        id: `0193b7c2-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`,
        state: "completed",
        version: 3,
        proposal: null,
        steps: [
          {
            step: "review",
            role: "reviewer",
            attempt_id: crypto.randomUUID(),
            attempt: 1,
            state: "completed",
            result: {
              findings: [
                {
                  research: false,
                  kind: "hypothesis",
                  claim: `Вывод ${n}: ${long}`,
                  status: "provisional",
                  alternative: "",
                  limitations: "",
                  action: "compare",
                  evidence: [],
                  unverified: false,
                },
              ],
            },
            reason: null,
            connection: { id: "local", client: "local", model: null, effort: null },
            observed_model: null,
            usage: { calls: 0, cost: 0, tokens: 0 },
          },
        ],
      },
    });
    const now = new Date().toISOString();
    const talk = { id: thread, title: "Мачта", created_at: now, updated_at: now };
    const replies: Record<string, unknown> = {
      "GET /api/v1/chat/threads/linker": { threads: [talk] },
      "GET /api/v1/chat/conversations/linker": { thread: talk, turns: [], unanswered: [] },
      [`POST /api/v1/catalyst/dialogue/threads/${thread}`]: { items: [1, 2, 3, 4, 5, 6].map(item) },
    };
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      const method = (input instanceof Request ? input.method : init?.method) ?? "GET";
      const reply = replies[`${method} ${url.pathname}`];
      return reply === undefined ? real(input, init) : Promise.resolve(Response.json(reply));
    };
  });
  await page.goto("./");
  await (await openColumn(page)).locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel");
  const log = panel.locator(".talk__log");
  await expect(log.getByRole("paragraph").filter({ hasText: /^Вывод 6:/ })).toBeAttached();
  // a talk is read without an account, and the way to have one stays in sight while the talk is long
  await expect(panel.getByRole("button", { name: "Войти" })).toBeInViewport({ ratio: 1 });
  const atEnd = () => log.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1);
  const down = panel.locator(".talk__down");
  await expect.poll(atEnd).toBe(true);
  await expect(down).toHaveCount(0);
  const box = await log.boundingBox();
  if (!box) throw new Error("the log has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  await expect(down).toBeVisible();
  const view = await log.boundingBox();
  const arrow = await down.boundingBox();
  if (!view || !arrow) throw new Error("no box");
  expect(arrow.y).toBeGreaterThanOrEqual(view.y + view.height);
  await down.click();
  await expect.poll(atEnd).toBe(true);
  await expect(down).toHaveCount(0);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Only the figure under a card is out of sight. A growing card still follows the end.
  await log.evaluate((el) => {
    el.scrollTop -= 44;
  });
  const row = log.locator("[data-turn]").last();
  await row.evaluate((el) => {
    el.style.paddingBottom = "2rem";
  });
  await expect.poll(atEnd).toBe(true);
  await log.evaluate((el) => {
    el.scrollTop -= 120;
  });
  const reading = await log.evaluate((el) => el.scrollTop);
  await row.evaluate((el) => {
    el.style.paddingBottom = "4rem";
    return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  expect(await log.evaluate((el) => el.scrollTop)).toBe(reading);
  await page.mouse.wheel(0, 600);
  await expect.poll(atEnd).toBe(true);
  const last = log.getByRole("button", { name: "Спросить ещё раз" }).last();
  const at = await last.boundingBox();
  const area = await log.boundingBox();
  if (!at || !area) throw new Error("no box");
  // the whole button lies inside the visible part of the log
  expect(at.y).toBeGreaterThanOrEqual(area.y - 1);
  expect(at.y + at.height).toBeLessThanOrEqual(area.y + area.height + 1);
  await page.route("**/catalyst/dialogue/*/again", (route) => route.abort());
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(log.getByRole("alert")).toBeVisible();
});

test("the figure below a note stays in the log when writing fails", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.fetch;
    const thread = crypto.randomUUID();
    const now = new Date().toISOString();
    const talk = { id: thread, title: "Мачта", created_at: now, updated_at: now };
    const turn = { thread, task: "ask", created_at: now, answered_at: now, sources: [], followups: [] };
    const offer = {
      id: crypto.randomUUID(),
      how: "folded",
      title: "Иней на мачте",
      text: "Утром сверить влажность.",
      links: [],
      crystal: null,
      folder: null,
      record: null,
      state: "offered",
    };
    // an older long answer is cut after its twelfth line: one of them and the card do not fill the log of a phone
    const older = [3, 2, 1].map((minutes) => ({
      ...turn,
      id: crypto.randomUUID(),
      created_at: new Date(Date.now() - minutes * 60_000).toISOString(),
      question: "Что было?",
      answer: "На мачте снова иней. ".repeat(200),
    }));
    const turns = [
      ...older,
      { ...turn, id: crypto.randomUUID(), question: "Запиши про иней", answer: offer.text, offer },
    ];
    const replies: Record<string, unknown> = {
      "/api/v1/chat/threads/linker": { threads: [talk] },
      "/api/v1/chat/conversations/linker": { thread: talk, turns, unanswered: [] },
      [`/api/v1/catalyst/dialogue/threads/${thread}`]: { items: [] },
    };
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.origin).pathname;
      if (path.endsWith("/note")) return Promise.reject(new TypeError("Failed to fetch"));
      return path in replies ? Promise.resolve(Response.json(replies[path])) : real(input, init);
    };
  });
  await page.goto("./");
  await (await openColumn(page)).locator(".sidebar__keeper").click();
  const log = page.locator("#agent-chat-panel .talk__log");
  const save = log.locator(".tnote__yes");
  await expect(save).toBeVisible();
  // the words are drawn a moment after the button of the card: the list has its height once the long ones are cut
  await expect(log.getByRole("button", { name: "Читать дальше" })).toHaveCount(3);
  await expect(log.locator(".tnote").getByText("Утром сверить влажность.")).toBeVisible();
  await expect(log.locator(".him")).toBeInViewport({ ratio: 1 });
  // up by the place of the figure: he is just below the lower edge, whatever room there is under him
  await log.evaluate((el) => {
    const top = el.querySelector(".him")?.getBoundingClientRect().top ?? 0;
    el.dispatchEvent(new Event("wheel"));
    el.scrollTop -= el.getBoundingClientRect().bottom - top;
  });
  await expect(log.locator(".him")).not.toBeInViewport({ ratio: 1 });
  await save.click();
  await expect(log.locator(".tnote").getByRole("alert")).toBeVisible();
  await expect(log.locator(".him")).toBeInViewport({ ratio: 1 });
});
