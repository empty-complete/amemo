import { screen } from "@testing-library/react";
import type { components } from "../../api/schema";
import { renderWithApp } from "../../test/render";
import { ResourceDecision } from "./ResourceDecision";

const job = (proposal: components["schemas"]["CatalystJob"]["proposal"]) =>
  ({
    id: "0193b7c2-0000-7000-8000-0000000000c1",
    state: "waiting_user",
    version: 4,
    steps: [],
    proposal,
  }) as unknown as components["schemas"]["CatalystJob"];

const connection = {
  id: "0193b7c2-0000-7000-8000-00000000a11a",
  client: "codex-api",
  model: "gpt-5.4-mini-2026-03-17",
  effort: null,
  cost: 9,
  tokens: 16384,
  calls: 1,
};

test("подписка упёрлась в лимит: один вопрос на задачу — ключ API или подождать", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({
        id: "0193b7c2-0000-7000-8000-0000000000d1",
        step: "dialectician",
        expires: 9e9,
        connection,
        switch: "provider_limit",
      })}
      refresh={() => {}}
    />,
  );
  expect(
    await screen.findByText("Лимит подписки исчерпан. Продолжить на ключе API или подождать?"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Продолжить на ключе API" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подождать" })).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/0193b7c2|signin/);
});

test("предложение шага называет подключение словами, а не номером", async () => {
  await renderWithApp(
    <ResourceDecision
      job={job({ id: "0193b7c2-0000-7000-8000-0000000000d2", step: "reviewer", expires: 9e9, connection })}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByText(/Ключ API OpenAI/)).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/0193b7c2/);
});
