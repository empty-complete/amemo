import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { db } from "../../mocks/db";
import { problem } from "../../mocks/documents";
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

test("повтор вопроса с пропавшим файлом объясняет отказ по-русски", async () => {
  const user = userEvent.setup();
  const files = [{ id: crypto.randomUUID(), kind: "text" as const, name: "Notes.txt" }];
  saved([{ ...asked(FIRST, "completed"), files }]);
  server.use(
    http.post("/api/v1/catalyst/dialogue/:job/again", () =>
      problem(404, "file_gone", { detail: "the file is not on this computer" }),
    ),
  );
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  await user.click(await screen.findByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Файла нет на этом компьютере");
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

test("обзор литературы без ответа повторяется обзором: с его записями, словами и адресом", async () => {
  const sent: unknown[] = [];
  const research = {
    action: "literature_review" as const,
    words: "mast height",
    url: "https://example.org/a",
  };
  const job = { ...asked(FIRST, "completed").job, intent: "research" };
  saved([{ message: "Как меняли высоту мачты?", research, job }]);
  server.use(
    http.get("*/api/v1/catalyst/research/browser", () =>
      HttpResponse.json({ enabled: true, allowed: [], denied: [], generation: 0, dynamic: false }),
    ),
    http.post("*/api/v1/catalyst/research/offers", async ({ request }) => {
      sent.push(await request.json());
      return new HttpResponse(null, { status: 503 });
    }),
  );
  await renderWithApp(<DialogueHistory owner="base/person:ann" thread={thread} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Повторить" }));
  const card = within(await screen.findByRole("region", { name: "Обзор литературы" }));
  // everything that will leave stands in sight, the address too
  expect(card.getByLabelText("Слова, которые уйдут в Europe PMC")).toHaveValue(research.words);
  expect(card.getByLabelText("Адрес страницы")).toBeVisible();
  await user.click(card.getByRole("button", { name: "Найти" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ ...research, topic: "Как меняли высоту мачты?", again: FIRST });
  expect(sent[0]).not.toHaveProperty("context");
});
