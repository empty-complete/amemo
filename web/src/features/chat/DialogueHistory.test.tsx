import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { draft, draftKey, updateDraft } from "./context";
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

test("схема не получилась: её слова снова в поле с кристаллом, написанное там остаётся ниже", async () => {
  const [crystal] = db.crystals;
  if (!crystal) throw new Error("no crystal in the mocks");
  const words = "Виды для полевых замеров";
  saved([
    {
      message: words,
      job: {
        id: "0193b000-0000-7000-8000-0000000000c3",
        version: 2,
        state: "completed",
        proposal: null,
        steps: [
          {
            step: "ontologist",
            role: "ontologist",
            attempt_id: "0193b000-0000-7000-8000-0000000000d1",
            attempt: 1,
            state: "completed",
            reason: null,
            connection: { id: "signin", client: "claude-code", model: "m", effort: null },
            observed_model: "m",
            usage: { cost: 0, tokens: null, calls: 1 },
            result: { crystal: crystal.id, invalid: true },
          },
        ],
      },
    },
  ]);
  const owner = "base/person:schema";
  const key = draftKey(owner, thread);
  updateDraft(key, { text: "Моя мысль" });
  const focus = vi.fn();
  await renderWithApp(<DialogueHistory owner={owner} thread={thread} onEdit={focus} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Изменить описание" }));
  await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
  const text = `/ontology &${crystal.name} ${words}\nМоя мысль`;
  expect(draft(key)).toMatchObject({
    text,
    entries: [{ kind: "mention", type: "crystal", id: crystal.id, label: crystal.name }],
  });
  // a second press only returns to the field
  await user.click(screen.getByRole("button", { name: "Изменить описание" }));
  await waitFor(() => expect(focus).toHaveBeenCalledTimes(2));
  expect(draft(key).text).toBe(text);
});

const FIRST = "0193b000-0000-7000-8000-0000000000c4";
const SECOND = "0193b000-0000-7000-8000-0000000000c5";
type Job = Items[number]["job"];

/** One question: its state and the steps that answered it. */
const asked = (id: string, state: Job["state"], steps: Job["steps"] = []): Items[number] => ({
  message: "О чём эта запись?",
  job: { id, version: 2, state, proposal: null, steps },
});
const answered = (step: string, role: string): Job["steps"][number] => ({
  step,
  role,
  attempt_id: "0193b000-0000-7000-8000-0000000000d2",
  attempt: 1,
  state: "completed",
  reason: null,
  connection: { id: "signin", client: "claude-code", model: "m", effort: null },
  observed_model: "m",
  usage: { cost: 0, tokens: null, calls: 1 },
  result: {
    findings: [
      {
        kind: "hypothesis",
        claim: "Мачту переставили",
        status: "supported",
        alternative: "",
        limitations: "",
        action: "",
        evidence: [],
        unverified: false,
      },
    ],
  },
});

test("вопрос задан ещё раз ниже: «Повторить» есть только у последнего", async () => {
  saved([asked(FIRST, "completed"), { ...asked(SECOND, "completed"), again: [FIRST] }]);
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  expect(await screen.findAllByText("Ответа нет")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Повторить" })).toHaveLength(1);
});

const CHECK = { name: "Проверить и сохранить" };

test("те же слова о другой записи: «Проверить и сохранить» есть у обоих ответов", async () => {
  const one = [answered("answer", "catalyst")];
  saved([asked(FIRST, "completed", one), asked(SECOND, "completed", one)]);
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  expect(await screen.findAllByRole("button", CHECK)).toHaveLength(2);
});

test.each([
  ["идёт", "running", [], 0],
  ["остановлена", "cancelled", [], 1],
  ["остановлена до рецензента", "partial", [answered("dialectician", "dialectician")], 1],
  ["готова", "completed", [answered("reviewer", "reviewer")], 0],
] as const)("проверка ответа %s: кнопка возвращается, если её нет ниже", async (_, state, steps, n) => {
  saved([
    asked(FIRST, "completed", [answered("answer", "catalyst")]),
    { ...asked(SECOND, state, [...steps]), again: [FIRST] },
  ]);
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  expect(await screen.findAllByText("О чём эта запись?")).toHaveLength(2);
  expect(screen.queryAllByRole("button", CHECK)).toHaveLength(n);
});
