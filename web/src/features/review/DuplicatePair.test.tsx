import { screen, within } from "@testing-library/react";
import type { components } from "../../api/schema";
import { renderWithApp } from "../../test/render";
import { DuplicatePair } from "./DuplicatePair";

type View = components["schemas"]["RecordView"];

const view = (ref: string, text: string): View => ({
  ref,
  target: "atom",
  revision: 1,
  payload: {
    kind: "person",
    label: { ru: "Пальчиковский В.В." },
    summary_plain: { ru: text },
  } as unknown as View["payload"],
  status: "auto_verified",
  review_state: "none",
  recorded_at: "2026-11-15T10:00:00Z",
  agent: "model:cowork",
  sources: [],
  open_items: [],
});

test("пара рядом: какая остаётся, тексты обеих, что совпало и что различается", async () => {
  const older = view("atm:019a0000-0000-7000-8000-000000000001", "Главный инженер проекта.");
  const newer = view("atm:019a0000-0000-7000-8000-000000000002", "Подписал акт приёмки.");
  await renderWithApp(
    <DuplicatePair
      pair={{ other: older, rule: "same_name", same: ["label"], differs: ["summary_plain"], proposal: null }}
      record={newer}
    />,
  );
  const pair = await screen.findByRole("region", { name: "Дубликат" });
  expect(pair).toHaveTextContent("Одно название");
  const stays = within(pair).getByText("Остаётся").closest("section");
  expect(stays).toHaveTextContent("Главный инженер проекта.");
  const goes = within(pair).getByText("Станет заменённой").closest("section");
  expect(goes).toHaveTextContent("Подписал акт приёмки.");
  expect(pair).toHaveTextContent("Совпадает: название");
  expect(pair).toHaveTextContent("Различается: описание");
});

test("пара карточек с файлами: страницы каждого, другой файл и первая разная страница", async () => {
  const older = view("atm:019a0000-0000-7000-8000-000000000001", "ГОСТ 2012.");
  const newer = view("atm:019a0000-0000-7000-8000-000000000002", "ГОСТ 2019.");
  await renderWithApp(
    <DuplicatePair
      pair={{
        other: older,
        rule: "same_name",
        same: ["label"],
        differs: [],
        proposal: null,
        files: { pages: [14, 16], differ: 3, other_file: true },
      }}
      record={newer}
    />,
  );
  const pair = await screen.findByRole("region", { name: "Дубликат" });
  expect(within(pair).getByText("Остаётся").closest("section")).toHaveTextContent("14 с.");
  expect(within(pair).getByText("Станет заменённой").closest("section")).toHaveTextContent("16 с.");
  expect(pair).toHaveTextContent("Другой файл той же работы · Отличие с с. 3");
});
