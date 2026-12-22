import { screen } from "@testing-library/react";
import type { components } from "../../api/schema";
import { renderWithApp } from "../../test/render";
import { ResourceDecision } from "./ResourceDecision";

type Proposal = components["schemas"]["CatalystJob"]["proposal"];

const job = (proposal: Proposal, state = "waiting_user") =>
  ({
    id: "0193b7c2-0000-7000-8000-0000000000c1",
    state,
    version: 4,
    steps: [],
    proposal,
  }) as unknown as components["schemas"]["CatalystJob"];

const question = {
  id: "0193b7c2-0000-7000-8000-0000000000d1",
  step: "dialectician",
  switch: "provider_limit",
  clients: ["codex-api"],
  cost: 28,
} as const;

test("подписка упёрлась в лимит: один вопрос на задачу — ключ API или подождать, двумя отдельными кнопками", async () => {
  await renderWithApp(
    <ResourceDecision job={job({ ...question, clients: ["codex-api"] })} refresh={() => {}} />,
  );
  expect(
    await screen.findByText("Лимит подписки исчерпан. Продолжить на ключе API или подождать?"),
  ).toBeInTheDocument();
  const wait = screen.getByRole("button", { name: "Подождать" });
  const paid = screen.getByRole("button", { name: "Продолжить на ключе API" });
  expect(wait).not.toBe(paid);
  expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  // the connection by name and the dearest step left; no model, no step code, no number
  expect(
    screen.getByText(/Ключ API OpenAI · до 28 центов США за шаг, не больше дневного бюджета ключа/),
  ).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/0193b7c2|signin|gpt-|dialectician/);
});

test.each([
  ["provider_refused", /не вошёл в учётную запись или не установлен/],
  ["provider_failed", /сейчас не отвечает/],
  ["runs_limit", /Запусков Каталиста за сутки больше нет/],
] as const)("причина %s — свой короткий текст", async (reason, text) => {
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"], switch: reason })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подождать" })).toBeInTheDocument();
  if (reason === "provider_failed") expect(document.body.textContent).not.toMatch(/вош/);
});

test("ожидание подписки: время следующей попытки, ключ API и остановка", async () => {
  const retry = Math.floor(new Date(2026, 11, 22, 14, 30).getTime() / 1000);
  await renderWithApp(
    <ResourceDecision
      job={job({ ...question, clients: ["codex-api"], waiting: "subscription", retry }, "waiting_budget")}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText("Ждёт подписку, следующая попытка в 14:30")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Продолжить на ключе API" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подождать" })).toBeNull();
});

test("временный сбой повторяется сам: ключ API не предлагается", async () => {
  const retry = Math.floor(new Date(2026, 11, 22, 9, 5).getTime() / 1000);
  await renderWithApp(
    <ResourceDecision
      job={job(
        { ...question, switch: "provider_failed", clients: [], waiting: "retry", retry },
        "waiting_budget",
      )}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(/повторю в 09:05/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Продолжить на ключе API" })).toBeNull();
});
