// «Ответить» на странице вопроса: отказ после окна отмены сказан строкой, «Новое решение» не меняет кристалл.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { UNDO_MS } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { AnswerQuestion } from "./AnswerQuestion";

type View = components["schemas"]["RecordView"];

const QUESTION = "atm:019a0000-0000-7000-8000-0000000000q1";
const LAB = "019a0000-0000-7000-8000-0000000000c1";
const question = {
  ref: QUESTION,
  target: "atom",
  revision: 1,
  status: "verified",
  review_state: "accepted",
  recorded_at: "2026-12-14T09:00:00Z",
  agent: "person:anna",
  sources: [],
  open_items: [],
  crystal: { id: LAB, name: "Лаборатория" },
  payload: { kind: "question", label: { ru: "Какой клей для фасада?" } },
} as unknown as View;

const decision = http.get("*/api/v1/suggest", () =>
  HttpResponse.json([
    { ref: "atm:d1", target: "atom", kind_or_class: "decision", label: "Клей на полиуретане" },
  ]),
);

/** «Ответить» → «Выбрать решение» → нажатие на запись: оно и есть ответ. */
async function answer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Ответить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Выбрать решение" }));
  const which = await screen.findByRole("dialog", { name: "Какая запись отвечает?" });
  await user.type(within(which).getByRole("combobox", { name: "Найти решение" }), "Клей");
  await user.click(await within(which).findByRole("option", { name: "Клей на полиуретане" }));
  await waitFor(() => expect(which).not.toBeInTheDocument());
}

test("«Выбрать решение»: отказ после окна отмены — строка рядом с «Ответить», а не тишина", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const sent: unknown[] = [];
  server.use(
    decision,
    http.post("*/api/v1/submit", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Unprocessable",
          status: 422,
          code: "invalid",
          detail: "no connection",
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  try {
    await renderWithApp(<AnswerQuestion view={question} />);
    await answer(user);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("«Отменить» после ответа: служба о нём не узнаёт", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const sent = vi.fn();
  server.use(
    decision,
    http.post("*/api/v1/submit", () => {
      sent();
      return HttpResponse.json({ records: [] });
    }),
  );
  try {
    await renderWithApp(
      <>
        <AnswerQuestion view={question} />
        <UndoToasts />
      </>,
    );
    await answer(user);
    await user.click(await screen.findByRole("button", { name: "Отменить" }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(sent).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("«Новое решение» открывает форму без кристалла в адресе: выбранный кристалл остаётся прежним", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<AnswerQuestion view={question} />);
  await user.click(await screen.findByRole("button", { name: "Ответить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Новое решение" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
  const search = router.state.location.search as Record<string, unknown>;
  expect(search).toMatchObject({ kind: "decision", answers: QUESTION });
  expect(search.crystal).toBeUndefined();
});
