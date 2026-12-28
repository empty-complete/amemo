import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { ResourceSettings } from "./ResourceSettings";
import "./i18n/load";

const ACCOUNT = "0193b7c2-0000-7000-8000-00000000c1a0";
const choices = [
  { id: "signin", client: "claude-code", model: "claude-opus-5-5", effort: "low" },
  { id: ACCOUNT, client: "claude-api", model: "claude-sonnet-5-5", effort: "low" },
];

test("строки ролей: имя роли и подключение словами, без кодов и номеров учётных записей", async () => {
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("*/api/v1/catalyst/settings", () =>
      HttpResponse.json({
        usage: [],
        parallel: 2,
        cost: 0,
        tokens: 0,
        calls: 0,
        runs: 40,
        enabled: true,
        chat_reserve: 0,
        mode: "balanced",
        currency: "USD",
        order: ["claude-code", "codex", "opencode", "claude-api", "codex-api"],
        roles: {},
        choices: { dialectician: choices, reviewer: choices },
        tariff: { version: "v", checked: "2026-12-21", review_by: "2027-03-21", stale: false },
      }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<ResourceSettings scope={["roles-test"]} />);
  // the roles are rarely changed: they wait under «Подробнее»
  await user.click(await screen.findByRole("button", { name: "Подробнее" }));
  const dialectician = selectTrigger("Диалектик");
  expect(selectTrigger("Рецензент")).toBeInTheDocument();
  const section = dialectician.closest("section");
  await user.click(dialectician);
  const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
  expect(options).toContain("Ваш Claude Code · claude-opus-5-5 · Низкое");
  expect(options).toContain("Ключ API Claude · claude-sonnet-5-5 · Низкое");
  expect(section?.textContent).not.toMatch(/signin|dialectician|reviewer|claude-code ·|0193b7c2| low/);
});

test("порядок подключений меняется стрелкой «выше» и сохраняется", async () => {
  const saved: unknown[] = [];
  let order = ["claude-code", "codex", "opencode", "claude-api", "codex-api"];
  const settings = () => ({
    usage: [],
    parallel: 2,
    cost: 0,
    tokens: 0,
    calls: 0,
    runs: 40,
    enabled: true,
    chat_reserve: 0,
    mode: "balanced",
    currency: "USD",
    order,
    roles: {},
    choices: {},
    tariff: { version: "v", checked: "2026-12-21", review_by: "2027-03-21", stale: false },
  });
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("*/api/v1/catalyst/settings", () => HttpResponse.json(settings())),
    http.put("*/api/v1/catalyst/settings", async ({ request }) => {
      const body = (await request.json()) as { order: string[] };
      saved.push(body);
      order = body.order;
      return HttpResponse.json(settings());
    }),
  );
  await renderWithApp(<ResourceSettings scope={["order-test"]} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Подробнее" }));
  (await screen.findByRole("button", { name: "Выше: Ваш Codex" })).click();
  await screen.findByRole("button", { name: "Выше: Ваш Claude Code" });
  expect(saved).toEqual([{ order: ["codex", "claude-code", "opencode", "claude-api", "codex-api"] }]);
  // the first one has nothing above it
  expect(screen.queryByRole("button", { name: "Выше: Ваш Codex" })).toBeNull();
  // OpenCode runs no step: it is not listed, and a key moves past it
  expect(screen.queryByText("OpenCode")).toBeNull();
  (await screen.findByRole("button", { name: "Выше: Ключ API Claude" })).click();
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]).toEqual({ order: ["codex", "claude-api", "opencode", "claude-code", "codex-api"] });
});

test("два Claude Code: роль показывает именно выбранную модель, а не первую того же входа", async () => {
  const two = [
    { id: "signin", client: "claude-code", model: "claude-opus-5-5", effort: "low" },
    { id: "signin", client: "claude-code", model: "claude-sonnet-5-5", effort: "low" },
  ];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("*/api/v1/catalyst/settings", () =>
      HttpResponse.json({
        usage: [],
        parallel: 2,
        cost: 0,
        tokens: 0,
        calls: 0,
        runs: 40,
        enabled: true,
        chat_reserve: 0,
        mode: "balanced",
        currency: "USD",
        order: ["claude-code", "codex", "opencode", "claude-api", "codex-api"],
        roles: { dialectician: two[1], reviewer: { ...two[0], model: "claude-opus-4-1" } },
        choices: { dialectician: two, reviewer: two },
        tariff: { version: "v", checked: "2026-12-21", review_by: "2027-03-21", stale: false },
      }),
    ),
  );
  await renderWithApp(<ResourceSettings scope={["two-claude"]} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Подробнее" }));
  expect(selectTrigger("Диалектик")).toHaveTextContent("claude-sonnet-5-5");
  // a sign-in whose model changed since follows by its client
  expect(selectTrigger("Рецензент")).toHaveTextContent("claude-opus-5-5");
});

test("на виду только решения человека, деньги в долларах; остальное под «Подробнее»", async () => {
  const saved: unknown[] = [];
  const settings = {
    usage: [],
    parallel: 2,
    cost: 500,
    tokens: 200000,
    calls: 20,
    runs: 40,
    enabled: true,
    chat_reserve: 0,
    mode: "balanced",
    currency: "USD",
    order: ["claude-code", "codex", "claude-api", "codex-api"],
    roles: {},
    choices: { dialectician: choices },
    tariff: { version: "v", checked: "2026-12-21", review_by: "2027-03-21", stale: false },
  };
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("*/api/v1/catalyst/settings", () => HttpResponse.json(settings)),
    http.put("*/api/v1/catalyst/settings", async ({ request }) => {
      saved.push(await request.json());
      return HttpResponse.json(settings);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ResourceSettings scope={["money-test"]} />);
  const money = await screen.findByRole("spinbutton", { name: "Ключи API: не больше в сутки, $" });
  expect(money).toHaveValue(5);
  expect(screen.getByRole("spinbutton", { name: "Запусков Claude Code или Codex в сутки" })).toHaveValue(40);
  expect(screen.queryByRole("spinbutton", { name: /Токены/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Диалектик/ })).toBeNull();
  await user.clear(money);
  await user.type(money, "7.5");
  await user.tab();
  await waitFor(() => expect(saved).toEqual([{ cost: 750 }]));
  // «Вопросы под ответом» are on until the person turns them off
  const questions = screen.getByRole("switch", { name: "Вопросы под ответом" });
  expect(questions).toBeChecked();
  await waitFor(() => expect(questions).toBeEnabled());
  await user.click(questions);
  await waitFor(() => expect(saved[1]).toEqual({ followups: false }));
});
