// «Расходы» of Catalyst: which part of the limit was his, what it went to, and how he is to spend.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { api } from "../../api/client";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { catalystUsage } from "../../mocks/catalystUsage";
import { server } from "../../mocks/node";
import { catalyst, catalystPage, ownModel, rowOf, working } from "../../test/catalyst";
import { choose, selectTrigger } from "../../test/select";
import { usagePolling } from "../statusbar/limits";

type Spent = components["schemas"]["CatalystUsage"];

const press = (name: string | RegExp) => screen.findByRole("button", { name });
const spent = (part: Partial<Spent>) =>
  server.use(http.get("*/api/v1/catalyst/usage", () => HttpResponse.json({ ...catalystUsage(), ...part })));
afterEach(async () => {
  usagePolling.set(true);
  await i18n.changeLanguage("ru");
});

test("a bar for each window with his part of it, and what the week went to", async () => {
  catalyst();
  await catalystPage("usage");
  const week = await screen.findByRole("meter", { name: "Неделя" });
  expect(week).toHaveAttribute("value", "33");
  expect(week.getAttribute("aria-valuetext")).toMatch(/^33\s%, Каталист ≈ 4\s% лимита, сброс /);
  expect(screen.getByRole("meter", { name: "Fable" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Лимит Claude" })).toBeInTheDocument();
  // a look at the found links is a part of finding them, choosing whom to ask is a part of the answer
  const table = await screen.findByRole("table");
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent?.replace(/\s/g, " "))).toEqual([
    "Поиск связейпригодилось 41 из 5046 %41 из 50",
    "Ответы28 %",
    "Сравнениепригодилось 63 из 6724 %63 из 67",
    "Документы2 %",
  ]);
});

test.each([
  ["ru", "Неделя", "Каталист ≥ 1,8 млн токенов", /Каталист: не меньше 1,8\sмлн токенов, сброс /],
  ["en", "Week", "Catalyst ≥ 1.8M tokens", /Catalyst: at least 1\.8M tokens, resets /],
] as const)("the meter shows and speaks the same lower bound in %s", async (lang, name, shown, spoken) => {
  await i18n.changeLanguage(lang);
  catalyst();
  const { limits } = catalystUsage();
  for (const bar of limits.flatMap((limit) => limit.windows)) {
    if (bar.kind !== "week") continue;
    bar.share = { level: "tokens", points: null };
    bar.tokens = 1_850_000;
    bar.partial = true;
  }
  spent({ limits });
  await catalystPage("usage");
  expect(await screen.findByText(shown)).toBeInTheDocument();
  const week = screen.getByRole("meter", { name });
  expect(week.getAttribute("aria-valuetext")).toMatch(spoken);
});

test("beside an own model the limit is of the one who works in the background", async () => {
  catalyst({ model: ownModel() });
  await catalystPage("usage");
  expect(await screen.findByRole("heading", { name: "Лимит Claude" })).toBeInTheDocument();
  expect(await screen.findByRole("meter", { name: "Неделя" })).toHaveAttribute("value", "33");
});

test("nothing was read and nothing was done: both are said, no number is guessed", async () => {
  catalyst();
  spent({ runs: 0, tokens: 0, purposes: [], results: [], limits: [] });
  server.use(http.get("*/api/v1/chat/usage", () => HttpResponse.json({ providers: [] })));
  await catalystPage("usage");
  expect(await screen.findByText("Лимит пока не прочитан")).toBeInTheDocument();
  expect(await screen.findByText("Каталист ещё не работал")).toBeInTheDocument();
  expect(screen.queryByRole("meter")).toBeNull();
});

test("a number older than a quarter of an hour says when it was read", async () => {
  catalyst();
  const read_at = "2026-12-04T09:30:00Z";
  const limits = catalystUsage().limits.map((limit) => ({
    ...limit,
    read_at,
    windows: limit.windows.map((w) => ({ ...w, read_at })),
  }));
  spent({ limits });
  server.use(http.get("*/api/v1/chat/usage", () => HttpResponse.json({ providers: [] })));
  await catalystPage("usage");
  expect(await screen.findByText(/^прочитано 4 декабря/)).toBeInTheDocument();
});

test("how he spends: his part of the week and the offers", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  const { go } = await catalystPage("usage");
  await choose(user, "Каталисту в неделю", /^До 20\s%$/);
  await waitFor(() => expect(selectTrigger("Каталисту в неделю")).toHaveTextContent("До 20 %"));
  await choose(user, "Каталисту в неделю", "Без предела");
  await user.click(await screen.findByRole("switch", { name: "Предлагать, как тратить меньше" }));
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent.map(([, body]) => body)).toEqual([{ week_share: 20 }, { week_share: null }, { offers: false }]);
  await user.click(await press("Подключения и траты"));
  expect(go).toHaveBeenCalledWith("usage/more");
});

test("the limit is read here also when the bar below is off, and the switch stays in its place", async () => {
  const user = userEvent.setup();
  usagePolling.set(false);
  catalyst();
  // looks at the question and leaves the answer to the mock
  const asked = new Set<string | null>();
  server.use(
    http.get("*/api/v1/chat/usage", ({ request }) => {
      asked.add(new URL(request.url).searchParams.get("once"));
    }),
  );
  // the journal knows of no window: a bar can come only from what was read now
  spent({ limits: [] });
  await catalystPage("usage");
  expect(await screen.findByRole("meter", { name: "Неделя" })).toHaveAttribute("value", "33");
  // and the passes of Catalyst do not read it after that
  expect([...asked]).toEqual(["true"]);
  const below = () => screen.getByRole("switch", { name: "Показывать лимит внизу" });
  expect(below()).not.toBeChecked();
  await user.click(below());
  expect(below()).toBeChecked();
  await user.click(below());
  expect(below()).not.toBeChecked();
  expect(screen.getByRole("meter", { name: "Неделя" })).toBeInTheDocument();
});

test("the background work that waits for its share says so beside the share", async () => {
  const until = new Date();
  until.setHours(23, 59, 0, 0);
  working({ held: { reason: "week_share", until: until.toISOString() } });
  catalyst();
  await catalystPage("usage");
  expect(await screen.findByText("Фоновая работа ждёт до 23:59")).toBeInTheDocument();
});

test("one offer: «Да» stays with the way back, and the question comes again after it", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ says: ["links"] });
  await catalystPage("usage");
  const ask = await screen.findByText("Искать связи раз в неделю?");
  expect(rowOf(ask)).toHaveTextContent("40 % расхода, а из 60 найденных пригодилось 2");
  await user.click(within(rowOf(ask)).getByRole("button", { name: "Да" }));
  expect(await screen.findByText("Связи ищу раз в неделю")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Как раньше" }));
  expect(await screen.findByText("Искать связи раз в неделю?")).toBeInTheDocument();
  expect(sent.map(([, body]) => body)).toEqual([{ answer: "yes" }, { answer: "back" }]);
});

test("the message about the new defaults is no offer: it is not here", async () => {
  catalyst({ says: ["defaults"] });
  await catalystPage("usage");
  await screen.findByRole("table");
  expect(screen.queryByText("Работаю в фоне раз в день")).toBeNull();
});

async function bill(part: Partial<Spent>) {
  const sent = catalyst();
  spent(part);
  await api.POST("/chat/providers/{provider}/accounts", {
    params: { path: { provider: "claude" } },
    body: { label: "Рабочий", key: "sk-ant-test-key-1234" },
  });
  sent.length = 0;
  await catalystPage("usage");
  return sent;
}

test.each([
  ["ru", true, true, 1_006_000, "≥ 999 тыс. токенов · ≥ $1,00"],
  ["en", true, false, 1_006_000, "≥ 999K tokens · $1.01"],
  ["ru", false, true, 1, "1 млн токенов · ≥ $0,000001"],
  ["en", false, false, 1_006_000, "1M tokens · $1.01"],
] as const)("bill bounds: %s, tokens %s, cost %s", async (lang, partial, costPartial, micros, words) => {
  await i18n.changeLanguage(lang);
  await bill({ tokens: 999_600, partial, money: { micros, partial: costPartial, prices_of: "2026-12-21" } });
  expect(await screen.findByText(words)).toBeVisible();
});

test("by a key: the tokens and the money of the week, and how much a day may take", async () => {
  const user = userEvent.setup();
  const sent = await bill({ money: { micros: 2_400_000, partial: false, prices_of: "2026-12-21" } });
  const row = rowOf(await screen.findByText("Ключ «Рабочий»"));
  await waitFor(() => expect(row).toHaveTextContent("890 тыс. токенов · $2,40"));
  expect(row).toHaveTextContent("По ценам от 21.12.2026.");
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.queryByText("Каталисту в неделю")).toBeNull();
  await choose(user, "Задачам по ключу в сутки", "До $2");
  await waitFor(() => expect(sent).toEqual([["PUT /catalyst/settings", { cost: 200 }]]));
  // the answers and the background work go on by the key: the row does not promise to hold them
  expect(rowOf(selectTrigger("Задачам по ключу в сутки"))).toHaveTextContent("идут без этого предела");
  // and his jobs can be told to spend nothing without losing the key
  await waitFor(() => expect(selectTrigger("Задачам по ключу в сутки")).toHaveTextContent("До $2"));
  await choose(user, "Задачам по ключу в сутки", "Ничего");
  await waitFor(() => expect(sent.at(-1)).toEqual(["PUT /catalyst/settings", { cost: 0 }]));
});

test("«Подключения и траты»: the order, the mode, and the numbers are erased after a question", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("usage/more");
  await user.click(await press("Ниже: Claude по подписке"));
  await waitFor(async () =>
    expect(await press("Ниже: Claude по подписке")).toHaveAttribute("aria-disabled", "true"),
  );
  await choose(user, "Режим", "Экономный");
  await user.click(await press("Стереть"));
  const ask = within(await screen.findByRole("alertdialog", { name: "Стереть статистику?" }));
  await user.click(ask.getByRole("button", { name: "Стереть" }));
  expect(await screen.findByText("Статистика стёрта")).toBeInTheDocument();
  expect(sent).toEqual([
    ["PUT /catalyst/settings", { order: ["codex", "claude-code", "opencode", "claude-api", "codex-api"] }],
    ["PUT /catalyst/settings", { mode: "economy" }],
    ["DELETE /catalyst/usage", null],
  ]);
  // no key: there is nothing that is paid by the day
  expect(screen.queryByText("Задачам по ключу в сутки")).toBeNull();
});
