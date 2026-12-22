import { screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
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
  await renderWithApp(<ResourceSettings scope={["roles-test"]} />);
  const dialectician = await screen.findByRole("combobox", { name: "Диалектик" });
  expect(screen.getByRole("combobox", { name: "Рецензент" })).toBeInTheDocument();
  const options = within(dialectician)
    .getAllByRole("option")
    .map((o) => o.textContent);
  expect(options).toContain("Ваш Claude Code · claude-opus-5-5 · Низкое");
  expect(options).toContain("Ключ API Claude · claude-sonnet-5-5 · Низкое");
  const section = dialectician.closest("section");
  expect(section?.textContent).not.toMatch(/signin|dialectician|reviewer|claude-code ·|0193b7c2| low/);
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
  const dialectician = await screen.findByRole("combobox", { name: "Диалектик" });
  expect(dialectician).toHaveValue("1");
  // a sign-in whose model changed since follows by its client
  expect(screen.getByRole("combobox", { name: "Рецензент" })).toHaveValue("0");
});
