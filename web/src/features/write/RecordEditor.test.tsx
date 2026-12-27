import {
  acceptCompletion,
  currentCompletions,
  moveCompletionSelection,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import * as Y from "yjs";
import { i18n } from "../../app/i18n";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { rememberCrystal } from "../crystals/choice";
import { SharedText } from "../live/collab";
import type { Together } from "../live/Together";
import { RecordPage } from "../record/RecordPage";
import { loadDraft, saveDraft } from "./drafts";
import { setMentionKind } from "./mentionKind";
import { emptyDraft } from "./proposal";
import { RecordEditor } from "./RecordEditor";
import { resetQueue, UNDO_MS } from "./submitQueue";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));
vi.mock("../source/PdfPage", () => ({ default: () => null }));

const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

afterEach(() => {
  resetQueue();
  vi.useRealTimers();
});

const selected = "CUT-FIXTURE";
const body = `before ${selected} after ${selected}`;

async function startCut() {
  const user = userEvent.setup();
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const write = vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(pending);
  const { unmount } = await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body }}
      draftKey="cut-fixture"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error("Missing CodeMirror editor");
  const anchor = body.indexOf(selected);
  act(() => view.dispatch({ selection: { anchor, head: anchor + selected.length } }));
  fireEvent.contextMenu(textbox);
  await user.click(await screen.findByRole("menuitem", { name: /Вырезать/ }));
  await waitFor(() => expect(write).toHaveBeenCalledWith(selected));
  expect(textbox).toHaveTextContent(body);
  return { view, textbox, resolve, reject, unmount };
}

test("отказ буфера при вырезании сохраняет текст и показывает причину", async () => {
  const { textbox, reject } = await startCut();
  await act(async () => reject(new DOMException("Denied", "NotAllowedError")));
  expect(textbox).toHaveTextContent(body);
  expect(screen.getByRole("alert")).toHaveTextContent(/Не удалось скопировать/);
  expect(screen.getByRole("alert")).toBeVisible();
});

test("вырезание удаляет только скопированное выделение после успешной записи", async () => {
  const { textbox, resolve } = await startCut();
  await act(async () => resolve());
  expect(textbox.textContent).toBe(body.replace(selected, ""));
});

test("смена выделения на тот же текст в другом месте отменяет удаление", async () => {
  const { textbox, view, resolve } = await startCut();
  const anchor = body.lastIndexOf(selected);
  act(() => view.dispatch({ selection: { anchor, head: anchor + selected.length } }));
  await act(async () => resolve());
  expect(textbox).toHaveTextContent(body);
  expect(view.state.selection.main.from).toBe(anchor);
});

test("правка во время записи в буфер сохраняет изменённый текст", async () => {
  const { textbox, view, resolve } = await startCut();
  act(() => view.dispatch({ changes: { from: body.length, insert: "!" }, userEvent: "input.type" }));
  await act(async () => resolve());
  expect(textbox).toHaveTextContent(`${body}!`);
});

test("закрытый редактор не получает отложенное удаление", async () => {
  const { unmount, view, resolve } = await startCut();
  unmount();
  await act(async () => resolve());
  expect(view.state.doc.toString()).toBe(body);
});

test("своя заметка правится: заголовок → новая ревизия после окна отмены", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }));
  const title = await screen.findByRole("textbox", { name: "Заголовок" });
  await user.clear(title);
  await user.type(title, "Проверить мачту после бури");
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  expect(
    await screen.findByRole("heading", { level: 1, name: "Проверить мачту после бури" }),
  ).toBeInTheDocument();
  expect(screen.getByText("версия 2")).toBeInTheDocument();
});

test("a #tag written in the body joins the tags in the pool's spelling; # completes from the pool", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const other = db.records.find((r) => r.ref !== N1);
  if (!other) throw new Error("нет образцов");
  other.tags = ["Обход"];
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
    }),
  );
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }));
  const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error("Missing CodeMirror editor");
  const end = view.state.doc.length;
  act(() =>
    view.dispatch({
      changes: { from: end, insert: " #об" },
      selection: { anchor: end + 4 },
      userEvent: "input.type",
    }),
  );
  expect(await screen.findByText("#Обход")).toBeInTheDocument();
  act(() =>
    view.dispatch({
      changes: { from: end, to: end + 4, insert: " обсудили #обход и #квартал-4" },
      userEvent: "input.type",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(expect.arrayContaining(["Обход", "квартал-4"]));
  expect(sent[0]?.proposals[0]?.payload.tags).not.toContain("обход");
});

test("пустой заголовок — замечание проверки у поля, правка снова открыта", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }));
  await user.clear(await screen.findByRole("textbox", { name: "Заголовок" }));
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  expect(await screen.findByText("Нужен заголовок")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Заголовок" })).toHaveAttribute("aria-invalid", "true");
});

const guidanceRu = 'Укажите  «A: B» и `field["code"]`.';
const guidanceEn = 'Give  “A: B” and `field["code"]`.';

test.each([
  ["ru", "template", guidanceEn],
  ["ru", "ucum", guidanceEn],
  ["ru", "template", 'См. `drawing.designation.long_code`: "A: １２".'],
  ["en", "template", guidanceEn],
  ["en", "template", guidanceRu],
])("editor displays the %s service response verbatim (%s, %s)", async (locale, code, message) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let language: string | null = null;
  server.use(
    http.post("/api/v1/submit", ({ request }) => {
      language = request.headers.get("Accept-Language");
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Rejected by the check",
          code: "check_rejected",
          status: 422,
          issues: [
            {
              code,
              severity: "violation",
              message,
              path: code === "ucum" ? "content.values[0].unit" : "label",
              ref: "proposals[0]",
            },
          ],
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  await i18n.changeLanguage(locale);
  try {
    await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
    await user.click(await screen.findByRole("button", { name: i18n.t("edit.edit") }));
    await user.click(await screen.findByRole("button", { name: i18n.t("edit.save") }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
    const alert = await screen.findByRole("alert");
    expect(language).toBe(locale);
    expect(alert).toBeVisible();
    expect(alert.textContent).toBe(message);
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});

test("запись модели правится: подсказка о статусе; «Поставить на проверку» — в меню «Ещё»", async () => {
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  expect(await screen.findByRole("menuitem", { name: "Поставить на проверку" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Записать своё рядом" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }));
  expect(await screen.findByText(/статус не изменится/)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Заголовок" })).toBeInTheDocument();
});

test("смена вида подставляет форму шаблона; своё свойство переживает исходник", async () => {
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }));
  await user.click(await screen.findByRole("button", { name: "Вид: Заметка. Сменить" }));
  await user.click(await screen.findByRole("button", { name: "Решение" }));
  expect(await screen.findByLabelText("Действует с")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Свойство" }));
  await user.type(screen.getByRole("textbox", { name: "Имя свойства" }), "Срочность{Enter}");
  await user.type(screen.getByRole("textbox", { name: "Срочность" }), "высокая");
  const kindRow = () =>
    screen.getByText("Вид", { selector: ".editor__kind > span" }).parentElement as HTMLElement;
  await user.click(within(kindRow()).getByRole("button", { name: "Исходник" }));
  const src = await screen.findByLabelText("Исходник записи");
  await waitFor(() => expect(src).toHaveTextContent("срочность: высокая"));
  await user.click(within(kindRow()).getByRole("button", { name: "Исходник" }));
  expect(await screen.findByRole("textbox", { name: "Срочность" })).toHaveValue("высокая");
});

test("@ in the editor offers people of the mention kind, also beyond the newest 200, never other kinds", async () => {
  const first = db.records[0];
  if (!first) throw new Error("no sample records");
  const person = (i: number, label: string) => ({
    ...first,
    ref: `atm:0193b7c2-0000-7000-8000-${String(900000000000 + i)}`,
    label,
    kind_or_class: "person",
    about: [],
    tags: [],
  });
  // a full page of people (the newest 200) and one older person only the text search finds
  db.records.push(...Array.from({ length: 200 }, (_, i) => person(i, `Человек ${i}`)));
  const older = { ...person(999, "Сидоров П."), ref: "atm:0193b7c2-0000-7000-8000-000000000999" };
  const note = { ref: "atm:0193b7c2-0000-7000-8000-000000000998", label: "Сидоров: заметка", target: "atom" };
  const kinds: string[][] = [];
  const seen = ({ request }: { request: Request }) => {
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/records") kinds.push(url.searchParams.getAll("kind"));
  };
  server.events.on("request:start", seen);
  // without a kind the server's page of 50 is all newer notes; with kind=person it is the older person
  const notes = Array.from({ length: 50 }, (_, i) => ({
    ...note,
    ref: `atm:0193b7c2-0000-7000-8000-${String(800000000000 + i)}`,
    kind_or_class: "note",
  }));
  server.use(
    http.get("/api/v1/suggest", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("kind") === "person"
          ? [{ ref: older.ref, label: older.label, target: "atom", kind_or_class: "person" }]
          : notes,
      ),
    ),
  );
  setMentionKind("person");
  try {
    await renderWithApp(
      <RecordEditor initial={emptyDraft()} draftKey="mention" onQueued={vi.fn()} onCancel={vi.fn()} />,
    );
    const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
    const view = EditorView.findFromDOM(textbox);
    if (!view) throw new Error("Missing CodeMirror editor");
    const offer = async (typed: string) => {
      act(() =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: typed },
          selection: { anchor: typed.length },
        }),
      );
      act(() => void startCompletion(view));
      let labels: string[] = [];
      await waitFor(() => {
        labels = currentCompletions(view.state).map((c) => c.label);
        expect(labels.length).toBeGreaterThan(0);
      });
      return labels;
    };
    // a person on the page of the newest is found by name, not among eight mixed suggestions
    expect(await offer("@Человек 19")).toContain("Человек 19");
    // an older person is found by the server search, and a record of another kind is never offered
    const labels = await offer("@Сидор");
    expect(labels).toContain("Сидоров П.");
    expect(labels).not.toContain("Сидоров: заметка");
    expect(kinds).toContainEqual(["person"]);
  } finally {
    server.events.removeListener("request:start", seen);
    localStorage.clear();
  }
});

const CODE_BODY = [
  "Старый текст #старый.",
  "```c",
  "#include <x>",
  "#define N 1",
  "```",
  "```css",
  "#app { color: #1a2b3c; background: #fff }",
  "```",
  "Акцент темы — #7c5cff, вложенный #project/alpha, `#inline` и https://x.io/a#frag",
].join("\n");

async function codeEditor(sent: { proposals: { payload: { tags?: string[] } }[] }[]) {
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Заметка", body: CODE_BODY, values: { tags: ["старый"] } }}
      recordId={N1}
      base={{ kind: "note", label: "Заметка", body: CODE_BODY, tags: ["старый"] }}
      draftKey="code-body"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  return user;
}

test("saving a record with code, colours and nested tags in the body adds no tags", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  const user = await codeEditor(sent);
  await screen.findByRole("textbox", { name: "Текст записи" });
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["старый"]);
});

test("only #tags new to the body join, outside code, links and colours; a removed tag stays removed", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  const user = await codeEditor(sent);
  const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error("Missing CodeMirror editor");
  await user.click(screen.getByRole("button", { name: "Убрать старый" }));
  const end = view.state.doc.length;
  act(() =>
    view.dispatch({
      changes: {
        from: end,
        insert: "\n```\n#ifdef X\n```\nцвет #a1b2c3, `#code`, [ссылка](https://a.io/#b), #новый и #area/sub",
      },
      userEvent: "input.type",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["новый", "area/sub"]);
});

test("a #tag in a restored draft that the stored body lacks joins the tags; a new record takes every body tag", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  // the draft restored from localStorage already has #новый in the body, the stored record does not
  const { unmount } = await renderWithApp(
    <RecordEditor
      initial={{
        ...emptyDraft("note"),
        label: "Заметка",
        body: "Итог #старый #новый",
        values: { tags: ["старый"] },
      }}
      recordId={N1}
      base={{
        kind: "note",
        label: "Заметка",
        body: { ru: "Итог #старый", en: "Sum #old" },
        tags: ["старый"],
      }}
      draftKey="restored-edit"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["старый", "новый"]);
  unmount();
  // a new note restored from its draft: nothing is stored yet, so every #tag of the body is new
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Новая", body: "Текст #квартал" }}
      draftKey="restored-new"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.proposals[0]?.payload.tags).toEqual(["квартал"]);
});

test("a new tag in the field and in the body with another case is saved once", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  const user = await codeEditor(sent);
  const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error("Missing CodeMirror editor");
  await user.type(screen.getByRole("combobox", { name: "Теги" }), "квартал{Enter}");
  const end = view.state.doc.length;
  act(() => view.dispatch({ changes: { from: end, insert: "\nИтог #Квартал" }, userEvent: "input.type" }));
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["старый", "квартал"]);
});

// two records with one name: the [[link]] must go to the one picked, also after the draft is restored
const TWIN_A = "atm:0193b7c2-5e1a-7d40-9f2e-0000000a0001";
const TWIN_B = "atm:0193b7c2-5e1a-7d40-9f2e-0000000a0002";
function twins() {
  const sent: { links?: { src: string; dst: string; rel: string }[] }[] = [];
  server.use(
    http.get("/api/v1/suggest", () =>
      HttpResponse.json(
        [TWIN_A, TWIN_B].map((ref) => ({ ref, target: "atom", kind_or_class: "note", label: "Мачта" })),
      ),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
    }),
  );
  return sent;
}

test.each([
  ["a restored draft links to the record picked for [[label]]", { мачта: TWIN_B }, TWIN_B],
  ["a draft saved without the picks still opens and links by name", undefined, TWIN_A],
])("%s", async (_name, wiki, dst) => {
  const sent = twins();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  // a draft as it lies in localStorage: the released version wrote no `wiki`
  const stored = JSON.stringify({ ...emptyDraft("note"), label: "Обход", body: "См. [[Мачта]]", wiki });
  await renderWithApp(
    <RecordEditor initial={JSON.parse(stored)} draftKey="twins" onQueued={vi.fn()} onCancel={vi.fn()} />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.links?.filter((l) => l.rel === "see_also").map((l) => l.dst)).toEqual([dst]);
});

test("picking a [[link]] stores the chosen record in the draft", async () => {
  twins();
  localStorage.clear();
  try {
    await renderWithApp(
      <RecordEditor
        initial={emptyDraft("note")}
        draftKey="twins-pick"
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
    const view = EditorView.findFromDOM(textbox);
    if (!view) throw new Error("Missing CodeMirror editor");
    act(() =>
      view.dispatch({
        changes: { from: 0, insert: "[[Мач" },
        selection: { anchor: 5 },
        userEvent: "input.type",
      }),
    );
    act(() => void startCompletion(view));
    await waitFor(() => expect(currentCompletions(view.state)).toHaveLength(2));
    // the second of the two same-name records
    // the editor takes keys in the list only after its short interaction delay
    let moved = false;
    await waitFor(() => {
      act(() => {
        moved = moveCompletionSelection(true)(view);
      });
      expect(moved).toBe(true);
    });
    act(() => void acceptCompletion(view));
    expect(view.state.doc.toString()).toBe("[[Мачта]]");
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("twins-pick") ?? "{}").wiki).toEqual({ мачта: TWIN_B }),
    );
  } finally {
    localStorage.clear();
  }
});

test("a restored draft of a record links to its linked record even when the links answer after the editor opened", async () => {
  const sent = twins();
  const view = db.views[N1];
  if (!view) throw new Error("нет образца");
  let answered = false;
  server.use(
    http.get("/api/v1/records/:ref/links", async ({ params }) => {
      await new Promise((r) => setTimeout(r, 3000));
      answered = true;
      return HttpResponse.json(
        params.ref === N1
          ? [
              {
                id: "ln-twin",
                rel: "see_also",
                direction: "out",
                other: { ref: TWIN_B, label: "Мачта", kind: "note" },
                note: null,
                confidence: null,
              },
            ]
          : [],
      );
    }),
  );
  // a draft of the released version: no `wiki`, the body links [[Мачта]]
  localStorage.setItem(
    `amemo.draft:edit:${N1}`,
    JSON.stringify({ ...emptyDraft("note"), label: "Обход", body: "См. [[Мачта]]", revision: view.revision }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  try {
    await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
    await user.click(await screen.findByRole("button", { name: /^Править, (⌘|Ctrl\+)E$/ }));
    await screen.findByRole("textbox", { name: "Текст записи" });
    await user.click(screen.getByRole("button", { name: "Записать" }));
    expect(answered).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 3500));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.links?.filter((l) => l.rel === "see_also").map((l) => l.dst)).toEqual([TWIN_B]);
  } finally {
    localStorage.clear();
  }
});

test("«Уже есть» ищет в кристалле переключателя — туда, куда пишется запись", async () => {
  const LAB = "0193b7c2-0000-7000-8000-0000000000e1";
  db.crystals.push({
    id: LAB,
    name: "Лаборатория",
    main: false,
    created_at: "2026-12-14T09:00:00Z",
  } as never);
  const asked: (string | null)[] = [];
  server.use(
    http.get("*/api/v1/duplicates/candidates", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("crystal"));
      return HttpResponse.json({ items: [] });
    }),
  );
  rememberCrystal(LAB);
  try {
    await renderWithApp(
      <RecordEditor
        initial={{ ...emptyDraft("person"), label: "Иванов Пётр" }}
        draftKey="same-name-crystal"
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await waitFor(() => expect(asked).toContain(LAB));
    expect(asked).not.toContain(null);
  } finally {
    rememberCrystal(null);
  }
});

test("a shared text once written reads the record again (read-6 live-moved-4)", async () => {
  const stale = vi.spyOn(QueryClient.prototype, "invalidateQueries");
  const onQueued = vi.fn();
  const together = {
    shared: new SharedText({
      crystal: "c",
      record: "r",
      room: "R",
      key: "K",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      slot: "ru",
      post: async () => ({ ok: true, status: 200, json: null }),
    }),
    showing: true,
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    answer: vi.fn(),
    save: vi.fn().mockResolvedValue("saved"),
    leave: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
  } as unknown as Together;
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-fixture"
      recordId={N1}
      together={together}
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  stale.mockClear();
  await userEvent.setup().click(await screen.findByRole("button", { name: "Записать" }));
  await waitFor(() => expect(onQueued).toHaveBeenCalled());
  expect(together.save).toHaveBeenCalled();
  expect(stale).toHaveBeenCalledWith({ queryKey: ["record"] });
  stale.mockRestore();
});

test("while its room has not opened, the ordinary editor stays with its text (read-11 live-documents-2)", async () => {
  const together = {
    shared: new SharedText({
      crystal: "c",
      record: "r",
      room: "R",
      key: "K",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      slot: "ru",
      post: async () => ({ ok: true, status: 200, json: null }),
    }),
    showing: false,
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    answer: vi.fn(),
    save: vi.fn(),
    leave: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
  } as unknown as Together;
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "свой текст" }}
      draftKey="shared-joining"
      recordId={N1}
      together={together}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(await screen.findByRole("textbox", { name: "Текст записи" })).toHaveTextContent("свой текст");
  // nor is the room's text written without it
  await userEvent.setup().click(screen.getByRole("button", { name: "Записать" }));
  expect(await screen.findByText("Не записалось, текст у вас")).toBeInTheDocument();
  expect(together.save).not.toHaveBeenCalled();
});

test("the question of another stands in the foot at «Записать», not above a long text (spec-27 live-7)", async () => {
  const answer = vi.fn();
  const together = {
    shared: null,
    showing: false,
    body: null,
    tick: 0,
    question: "Борис, Вера",
    waiting: false,
    apart: null,
    ask: null,
    answer,
    save: vi.fn(),
    leave: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
  } as unknown as Together;
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "строка\n".repeat(60) }}
      draftKey="question-fixture"
      recordId={N1}
      together={together}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const question = await screen.findByText("Борис, Вера: вместе?");
  const foot = question.closest(".editor__foot");
  expect(foot).toHaveClass("editor__foot--stick");
  expect(within(foot as HTMLElement).getByRole("button", { name: "Записать" })).toBeInTheDocument();
  await userEvent.setup().click(within(foot as HTMLElement).getByRole("button", { name: "Вместе" }));
  expect(answer).toHaveBeenCalledWith(true);
  expect(screen.getAllByText("Борис, Вера: вместе?")).toHaveLength(1);
});

test("beside a shared text the ordinary draft keeps the body of before, and «Исходник» is away (read-13 live-0)", async () => {
  const shared = new SharedText({
    crystal: "c",
    record: "r",
    room: "R",
    key: "K",
    me: { name: "Анна", color: "#000", colorLight: "#0003" },
    slot: "ru",
    post: async () => ({ ok: true, status: 200, json: null }),
  });
  shared.text.insert(0, "общий текст");
  const typed = { current: null as (() => { text: string } | null) | null };
  const settle = vi.fn();
  const together = {
    shared,
    showing: true,
    body: "до общего",
    typed,
    settle,
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    answer: vi.fn(),
    save: vi.fn(),
    leave: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
  } as unknown as Together;
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "до общего" }}
      draftKey="shared-draft"
      recordId={N1}
      together={together}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const body = await screen.findByRole("textbox", { name: "Текст записи" });
  expect(body).toHaveTextContent("общий текст");
  expect(typed.current?.()?.text).toBe("общий текст");
  await waitFor(() => expect(settle).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: "Исходник" })).toBeNull();
  await userEvent.setup().type(screen.getByRole("textbox", { name: "Заголовок" }), "Мачта");
  await waitFor(() => expect(loadDraft("shared-draft")).toMatchObject({ label: "Мачта", body: "до общего" }));
  shared.leave();
});

type Way = { off: () => void };

/** An editor whose shared text can be taken away while it is open. */
function Leaving({ together, way }: { together: Together; way: Way }) {
  const [on, setOn] = useState(true);
  way.off = () => setOn(false);
  return (
    <RecordEditor
      initial={{ ...emptyDraft(), body: "до общего" }}
      draftKey="shared-away"
      recordId={N1}
      together={on ? together : { ...together, shared: null, showing: false, body: null }}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />
  );
}

test("a shared text that leaves an open editor gives back the text of before (read-15 live-editor-1)", async () => {
  const shared = new SharedText({
    crystal: "c",
    record: "r",
    room: "R",
    key: "K",
    me: { name: "Анна", color: "#000", colorLight: "#0003" },
    slot: "ru",
    post: async () => ({ ok: true, status: 200, json: null }),
  });
  shared.text.insert(0, "общий текст");
  const together = {
    shared,
    showing: true,
    body: "до общего",
    typed: { current: null },
    settle: vi.fn(),
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    refused: null,
    unsaved: null,
  } as unknown as Together;
  const way: Way = { off: () => {} };
  await renderWithApp(<Leaving together={together} way={way} />);
  expect(await screen.findByRole("textbox", { name: "Текст записи" })).toHaveTextContent("общий текст");
  act(() => way.off());
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Текст записи" })).toHaveTextContent("до общего"),
  );
  await userEvent.setup().type(screen.getByRole("textbox", { name: "Заголовок" }), "Мачта");
  await waitFor(() => expect(loadDraft("shared-away")).toMatchObject({ label: "Мачта", body: "до общего" }));
  shared.leave();
});

type Again = { draw: () => void };

/** An editor drawn again when its shared text has a new document (useTogether, onMoved). */
function Moving({ together, again }: { together: Together; again: Again }) {
  const [, setN] = useState(0);
  again.draw = () => setN((n) => n + 1);
  return (
    <RecordEditor
      initial={{ ...emptyDraft(), body: "до общего" }}
      draftKey="shared-moved"
      recordId={N1}
      together={together}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />
  );
}

test("a shared text with a new document is shown and typed in anew (read-16)", async () => {
  const shared = new SharedText({
    crystal: "c",
    record: "r",
    room: "R",
    key: "K",
    me: { name: "Анна", color: "#000", colorLight: "#0003" },
    slot: "ru",
    post: async () => ({ ok: true, status: 200, json: null }),
  });
  const open = (origin: string, text: string, more = {}) => {
    const doc = new Y.Doc();
    doc.getText("body").insert(0, text);
    const update = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
    shared.receive("room.open", { room: "R", origin, update, version: 0, fields: {}, ...more });
  };
  open("O", "shared");
  const typed = { current: null as (() => { text: string } | null) | null };
  const together = {
    shared,
    showing: true,
    body: "до общего",
    typed,
    settle: vi.fn(),
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    refused: null,
    unsaved: null,
  } as unknown as Together;
  const again: Again = { draw: () => {} };
  await renderWithApp(<Moving together={together} again={again} />);
  expect(await screen.findByRole("textbox", { name: "Текст записи" })).toHaveTextContent("shared");
  await shared.enter();
  act(() => {
    open("O2", "shared and Vera", { moved: true });
    again.draw();
  });
  await waitFor(() => expect(typed.current?.()?.text).toBe("shared and Vera"));
  act(() => shared.text.insert(0, "Now "));
  expect(typed.current?.()?.text).toBe("Now shared and Vera"); // the editor is bound to the new document
  shared.leave();
});

/** A shared text whose save answers when it is told to. */
function savedShared() {
  const save = { finish: (_: string) => {} };
  const together = {
    shared: new SharedText({
      crystal: "c",
      record: "r",
      room: "R",
      key: "K",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      slot: "ru",
      post: async () => ({ ok: true, status: 200, json: null }),
    }),
    showing: true,
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    answer: vi.fn(),
    save: vi.fn(
      () =>
        new Promise((r) => {
          save.finish = r;
        }),
    ),
    leave: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
  } as unknown as Together;
  return { together, save };
}

test("nothing can be typed while a shared text is saved; «Отмена» stays (read-9 live-screens-3)", async () => {
  const { together, save } = savedShared();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-busy"
      recordId={N1}
      together={together}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const title = await screen.findByRole("textbox", { name: "Заголовок" });
  expect(title.closest("[inert]")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Записать" }));
  await waitFor(() => expect(title.closest("[inert]")).not.toBeNull());
  const foot = document.querySelector(".editor__foot");
  expect(foot).not.toBeNull();
  expect(foot?.closest("[inert]")).toBeNull();
  save.finish("moved");
  await waitFor(() => expect(title.closest("[inert]")).toBeNull());
});

test("the answer to a shared save closes no other editor and drops no newer draft (read-22 editor-4)", async () => {
  const { together, save } = savedShared();
  const onQueued = vi.fn();
  const { unmount } = await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-later"
      recordId={N1}
      together={together}
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  await userEvent.setup().click(await screen.findByRole("button", { name: "Записать" }));
  await waitFor(() => expect(together.save).toHaveBeenCalled());
  unmount(); // the same record is opened again and typed in meanwhile
  saveDraft("shared-later", { ...emptyDraft(), body: "новый" });
  await act(async () => save.finish("saved"));
  expect(loadDraft("shared-later")).toMatchObject({ body: "новый" });
  expect(onQueued).not.toHaveBeenCalled();
});

test("the title of a card with a bibliographic title cannot be typed in the note editor", async () => {
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), kind: "document", label: "Ветер" }}
      recordId="atm:0190f0a0-0000-7000-8000-000000000001"
      base={{ kind: "document", label: { ru: "Ветер" }, bib: { type: "document", title: "Ветер" } }}
      draftKey="card-title"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(await screen.findByRole("textbox", { name: "Заголовок" })).toHaveAttribute("readonly");
});
