import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DialogueHistory } from "./DialogueHistory";

type Items = components["schemas"]["DialogueHistory"]["items"];

const thread = "0193b7c2-5e1a-7d40-9f2e-000000000001";
const atom = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";

function saved(items: Items) {
  server.use(http.post("/api/v1/catalyst/dialogue/threads/:thread", () => HttpResponse.json({ items })));
}

test("источник изменился после ответа: ответ остаётся, ниже одна строка и выбор заново", async () => {
  saved([
    {
      message: "Сравни эти две позиции",
      stale_atoms: [atom],
      job: {
        id: "0193b000-0000-7000-8000-0000000000c1",
        version: 3,
        state: "completed",
        proposal: null,
        steps: [],
      },
    },
  ]);
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  expect(await screen.findByText("Сравни эти две позиции")).toBeInTheDocument();
  expect(screen.getByText(/Источник изменился после этого ответа/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Показать актуальные фрагменты" })).toBeInTheDocument();
});

test("задача ждёт нового выбора фрагмента: только кнопка выбора, без строки об ответе", async () => {
  saved([
    {
      message: "Сравни выбранный фрагмент",
      stale_atoms: [atom],
      job: {
        id: "0193b000-0000-7000-8000-0000000000c2",
        version: 5,
        state: "paused",
        held: "selection_changed",
        proposal: null,
        steps: [],
      },
    },
  ]);
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  expect(await screen.findByText("Сравни выбранный фрагмент")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Показать актуальные фрагменты" })).toBeInTheDocument();
  expect(screen.queryByText(/после этого ответа/)).toBeNull();
});

test("вопрос задан ещё раз ниже: «Повторить» есть только у последнего", async () => {
  const unanswered = (id: string) => ({
    message: "Что говорит запись?",
    job: { id, version: 2, state: "completed" as const, proposal: null, steps: [] },
  });
  saved([
    unanswered("0193b000-0000-7000-8000-0000000000c4"),
    unanswered("0193b000-0000-7000-8000-0000000000c5"),
  ]);
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  expect(await screen.findAllByText("Ответа нет")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Повторить" })).toHaveLength(1);
});
