import { expect, test } from "@playwright/test";

// The Catalyst panel without a connected chat model: header on top, the field at the bottom and one scrolling log
// between them. A long history must be reachable with the mouse wheel, and its last button with a plain click.
test("a long answer without a chat model scrolls, its last button takes a click", async ({
  page,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 720 });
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
                  research: true,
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
    const replies: Record<string, unknown> = {
      "GET /api/v1/chat/threads/linker": {
        threads: [{ id: thread, title: "Мачта", created_at: now, updated_at: now }],
      },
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
  if (isMobile) await page.getByRole("button", { name: "Меню", exact: true }).click();
  await page.locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel");
  const log = panel.getByRole("log");
  // the claim line of the last finding (its closed «save as record» panel keeps the same text in a hidden field)
  await expect(log.getByRole("paragraph").filter({ hasText: /^Вывод 6:/ })).toBeAttached();
  // the field and the way to connect stay in sight while the log is long
  await expect(panel.getByRole("button", { name: "Подключить модель" })).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole("button", { name: "Начать запрос с выбором контекста" })).toBeInViewport({
    ratio: 1,
  });
  // the wheel over the log scrolls it to the end; no script moves it
  const box = await log.boundingBox();
  if (!box) throw new Error("the log has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 600);
  await expect
    .poll(() => log.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1))
    .toBe(true);
  const last = log.getByRole("button", { name: "Действия с выводом" }).last();
  const at = await last.boundingBox();
  const area = await log.boundingBox();
  if (!at || !area) throw new Error("no box");
  // the whole button lies inside the visible part of the log
  expect(at.y).toBeGreaterThanOrEqual(area.y - 1);
  expect(at.y + at.height).toBeLessThanOrEqual(area.y + area.height + 1);
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(last).toHaveAttribute("aria-expanded", "true");
});
