import {
  acceptCompletion,
  currentCompletions,
  moveCompletionSelection,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import * as Y from "yjs";
import { i18n } from "../../app/i18n";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { onPage } from "../../test/onPage";
import { renderWithApp } from "../../test/render";
import { typedService } from "../../test/typedService";
import { rememberTarget } from "../crystals/choice";
import { type Ended, SharedText } from "../live/collab";
import type { Together } from "../live/Together";
import { RecordPage } from "../record/RecordPage";
import { layDown } from "./asked";
import { draftKey, loadDraft, ownDraftKey, saveDraft } from "./drafts";
import { setMentionKind } from "./mentionKind";
import { emptyDraft, fromPayload } from "./proposal";
import { RecordEditor, type RecordEditorProps } from "./RecordEditor";
import { type Batch, flushAll, landing, resetQueue, UNDO_MS, usePending, wayOf } from "./submitQueue";
import * as uploads from "./uploadObject";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));
vi.mock("../source/PdfPage", () => ({ default: () => null }));

const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";

// an editor left with a text in it sends it: nothing of it goes into the next test
afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
  window.localStorage.clear();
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
      session={onPage().session}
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
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  const title = await screen.findByRole("textbox", { name: "Название" });
  await user.clear(title);
  await user.type(title, "Проверить мачту после бури");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  expect(
    await screen.findByRole("heading", { level: 1, name: "Проверить мачту после бури" }),
  ).toBeInTheDocument();
  expect(await screen.findByText("2 версии")).toBeInTheDocument();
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
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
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
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(expect.arrayContaining(["Обход", "квартал-4"]));
  expect(sent[0]?.proposals[0]?.payload.tags).not.toContain("обход");
});

test("пустой заголовок — строка говорит, чего нет, а «Исправить» ведёт к полю с замечанием", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.clear(await screen.findByRole("textbox", { name: "Название" }));
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  expect(await screen.findByText("Не записалось")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Нет названия." })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Исправить" }));
  expect(await screen.findByText("Нужен заголовок")).toBeInTheDocument();
  expect(screen.getByText("Не записалось", { selector: ".sessline__words" })).toBeInTheDocument();
  expect(screen.queryByText("amemo не принимает этот текст.")).toBeNull();
  const title = screen.getByRole("textbox", { name: "Название" });
  expect(title).toHaveAttribute("aria-invalid", "true");
  await waitFor(() => expect(title).toHaveFocus());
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
    await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
    await user.click(await screen.findByRole("button", { name: i18n.t("page.edit") }));
    await user.type(await screen.findByRole("textbox", { name: i18n.t("edit.title") }), " 2");
    await user.click(screen.getByRole("button", { name: i18n.t("page.done") }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
    await user.click(await screen.findByRole("button", { name: i18n.t("session.fix") }));
    await screen.findByRole("textbox", { name: i18n.t("edit.title") });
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

/** «Исходник» comes and goes by its key alone. */
const toggleSource = () => fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });

test("смена вида подставляет форму шаблона; своё свойство переживает исходник", async () => {
  const user = userEvent.setup();
  // the starting text of a kind is for new records: a written one keeps its own to the letter
  Object.assign(db.templates.find((x) => x.code === "decision") ?? {}, { start: { ru: "## Решили\n" } });
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  const text = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  const words = text?.state.doc.toString();
  await user.click(await screen.findByRole("button", { name: "Все поля" }));
  const kind = await screen.findByRole("button", { name: "Вид: Заметка. Сменить" });
  expect(kind).toHaveClass("fld");
  expect(kind).not.toHaveClass("pill");
  expect(kind.querySelector('i[aria-hidden="true"]')).toBeInTheDocument();
  await user.click(kind);
  await user.click(await screen.findByRole("button", { name: "Решение" }));
  expect(await screen.findByLabelText("Действует")).toBeInTheDocument();
  expect(words).toBeTruthy();
  expect(text?.state.doc.toString()).toBe(words);
  await user.click(screen.getByRole("button", { name: "Свойство" }));
  await user.type(screen.getByRole("textbox", { name: "Имя свойства" }), "Срочность{Enter}");
  await user.type(screen.getByRole("textbox", { name: "Срочность" }), "высокая");
  toggleSource();
  const src = await screen.findByLabelText("Исходник записи");
  await waitFor(() => expect(src).toHaveTextContent("srochnost: высокая"));
  toggleSource();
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
      <RecordEditor
        initial={emptyDraft()}
        draftKey="mention"
        session={onPage().session}
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />,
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

const KEY = draftKey("edit", N1);
const FRESH = draftKey("new", "test");
/** The text is packed, and its time to undo is over. */
const goes = async (id = N1.slice(4)) => {
  await waitFor(() => expect(wayOf(id)).toBe("waits"));
  act(flushAll);
};

test("при правке записи одинаковые цитаты в PDF и по DOI уходят с разными источниками", async () => {
  const quote = "Измерения у верхней опоры";
  const first = {
    object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a1",
    object_version: 2,
    selectors: [{ type: "page", value: "2" }],
    quote,
  };
  const base = { kind: "note", label: "Обход", body: "Два измерения", sources: [first] };
  const { session, done } = onPage(base);
  const sent: Batch[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as Batch);
    }),
  );
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const upload = vi.spyOn(uploads, "uploadObject").mockImplementationOnce(async () => {
    await pending;
    return {
      id: "0193b7c2-5e1a-7d40-9f2e-0000000000ff",
      kind: "file" as const,
      media_type: "application/pdf",
      original_name: "A.pdf",
      versions: [{ n: 1, digest: "sha256:abc", size: 1, recorded_at: "2026-03-01T00:00:00Z" }],
      uploaded_version: 1,
    };
  });
  try {
    const user = userEvent.setup();
    await renderWithApp(
      <RecordEditor
        initial={fromPayload(base, undefined, "atom")}
        recordId={N1}
        base={base}
        draftKey={KEY}
        session={session}
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Добавить источник" }));
    const picker = within(await screen.findByRole("dialog", { name: "Источник" }));
    await user.upload(
      picker.getByLabelText("Добавить файл", { selector: "input" }),
      new File(["A"], "A.pdf", { type: "application/pdf" }),
    );
    expect(upload).toHaveBeenCalledTimes(1);
    await user.click(picker.getByRole("button", { name: "Ссылка или DOI" }));
    const identifier = "10.1234/tower";
    await user.type(picker.getByRole("textbox", { name: "Ссылка или DOI" }), identifier);
    await user.type(picker.getByRole("textbox", { name: /^Цитата —/ }), quote);
    await act(async () => release());
    await user.click(picker.getByRole("button", { name: "Добавить" }));
    done();
    await goes();
    await waitFor(() => expect(sent).toHaveLength(1));
    const record = sent[0]?.proposals[0];
    expect(record?.record_id).toBe(N1.slice(4));
    expect(record?.payload.sources).toEqual([first, { identifier, object_version: 1, quote }]);
  } finally {
    release();
    upload.mockRestore();
  }
});

async function codeEditor(sent: { proposals: { payload: { tags?: string[] } }[] }[]) {
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
    }),
  );
  const user = userEvent.setup();
  const base = { kind: "note", label: "Заметка", body: CODE_BODY, tags: ["старый"] };
  const { session, done } = onPage(base);
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Заметка", body: CODE_BODY, values: { tags: ["старый"] } }}
      recordId={N1}
      base={base}
      draftKey={KEY}
      session={session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  return { user, done };
}

test("saving a record with code, colours and nested tags in the body adds no tags", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  const { user, done } = await codeEditor(sent);
  await user.type(await screen.findByRole("textbox", { name: "Название" }), " о цвете");
  done();
  await goes();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["старый"]);
});

test("only #tags new to the body join, outside code, links and colours; a removed tag stays removed", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  const { user, done } = await codeEditor(sent);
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
  done();
  await goes();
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
  // the draft restored from localStorage already has #новый in the body, the stored record does not
  const left = {
    ...emptyDraft("note"),
    label: "Заметка",
    body: "Итог #старый #новый",
    values: { tags: ["старый"] },
  };
  saveDraft(KEY, left);
  const base = {
    kind: "note",
    label: "Заметка",
    body: { ru: "Итог #старый", en: "Sum #old" },
    tags: ["старый"],
  };
  const stored = onPage(base);
  const { unmount } = await renderWithApp(
    <RecordEditor
      initial={left}
      recordId={N1}
      base={base}
      draftKey={KEY}
      session={stored.session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  stored.done();
  await goes();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["старый", "новый"]);
  unmount();
  // a new note restored from its draft: nothing is stored yet, so every #tag of the body is new
  const { session, done } = onPage();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Новая", body: "Текст #квартал" }}
      draftKey={FRESH}
      session={session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  done();
  await goes(FRESH);
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.proposals[0]?.payload.tags).toEqual(["квартал"]);
});

test("a new tag in the field and in the body with another case is saved once", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  const { user, done } = await codeEditor(sent);
  const textbox = await screen.findByRole("textbox", { name: "Текст записи" });
  const view = EditorView.findFromDOM(textbox);
  if (!view) throw new Error("Missing CodeMirror editor");
  await user.type(screen.getByRole("combobox", { name: "Теги" }), "квартал{Enter}");
  const end = view.state.doc.length;
  act(() => view.dispatch({ changes: { from: end, insert: "\nИтог #Квартал" }, userEvent: "input.type" }));
  done();
  await goes();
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
  const { session, done } = onPage();
  // a draft as it lies in localStorage: the released version wrote no `wiki`
  const stored = JSON.stringify({ ...emptyDraft("note"), label: "Обход", body: "См. [[Мачта]]", wiki });
  await renderWithApp(
    <RecordEditor
      initial={JSON.parse(stored)}
      draftKey={FRESH}
      session={session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  done();
  await goes(FRESH);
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
        session={onPage().session}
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
    await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
    await user.click(await screen.findByRole("button", { name: "Править" }));
    await screen.findByRole("textbox", { name: "Текст записи" });
    await user.click(screen.getByRole("button", { name: "Готово" }));
    expect(answered).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 3500));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.links?.filter((l) => l.rel === "see_also").map((l) => l.dst)).toEqual([TWIN_B]);
  } finally {
    localStorage.clear();
  }
});

test("«Уже есть» ищет в том кристалле, куда пишется запись", async () => {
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
  rememberTarget(LAB);
  try {
    await renderWithApp(
      <RecordEditor
        initial={{ ...emptyDraft("person"), label: "Иванов Пётр" }}
        draftKey="same-name-crystal"
        session={onPage().session}
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await waitFor(() => expect(asked).toContain(LAB));
    expect(asked).not.toContain(null);
  } finally {
    rememberTarget(null);
  }
});

test("«Готово» writes a shared text, reads the record again and closes its editor (read-6 live-moved-4)", async () => {
  const stale = vi.spyOn(QueryClient.prototype, "invalidateQueries");
  const [onQueued, onCancel] = [vi.fn(), vi.fn()];
  const { together, save } = savedShared();
  const { session, done } = onPage();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-fixture"
      recordId={N1}
      session={session}
      together={together}
      onQueued={onQueued}
      onCancel={onCancel}
    />,
  );
  await screen.findByRole("textbox", { name: "Название" });
  stale.mockClear();
  done();
  await waitFor(() => expect(together.save).toHaveBeenCalled());
  expect(onCancel).not.toHaveBeenCalled();
  save.finish("saved");
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  expect(stale).toHaveBeenCalledWith({ queryKey: ["record"] });
  stale.mockRestore();
  expect(onQueued).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("a room that has not opened holds nothing up: «Готово» ends the ordinary text", async () => {
  const { together } = savedShared();
  const { session, done } = onPage();
  const onQueued = vi.fn();
  const key = draftKey("edit", N1);
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), label: "Мачта", body: "свой текст" }}
      draftKey={key}
      recordId={N1}
      session={session}
      together={{ ...together, showing: false }}
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  expect(await screen.findByRole("textbox", { name: "Текст записи" })).toHaveTextContent("свой текст");
  await userEvent.setup().type(screen.getByRole("textbox", { name: "Название" }), " М-2");
  done();
  expect(onQueued).toHaveBeenCalledTimes(1);
  expect(loadDraft(key)).toMatchObject({ label: "Мачта М-2", session: { state: "ended" } });
  expect(together.save).not.toHaveBeenCalled();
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
      session={onPage().session}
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
  toggleSource();
  expect(screen.queryByLabelText("Исходник записи")).toBeNull();
  await userEvent.setup().type(screen.getByRole("textbox", { name: "Название" }), "Мачта");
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
      session={onPage().session}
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
  await userEvent.setup().type(screen.getByRole("textbox", { name: "Название" }), "Мачта");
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
      session={onPage().session}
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
    keep: () => true,
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
  } as unknown as Together;
  return { together, save };
}

test("nothing can be typed while a shared text is saved (read-9 live-screens-3)", async () => {
  const { together, save } = savedShared();
  const { session, done } = onPage();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-busy"
      recordId={N1}
      session={session}
      together={together}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const title = await screen.findByRole("textbox", { name: "Название" });
  expect(title.closest("[inert]")).toBeNull();
  done();
  await waitFor(() => expect(title.closest("[inert]")).not.toBeNull());
  save.finish("moved");
  await waitFor(() => expect(title.closest("[inert]")).toBeNull()); // not written: the editor stays with the text
});

test("a shared text of a card an older server would cut: the page is told why", async () => {
  const { together, save } = savedShared();
  const { session, done } = onPage();
  const onNotWritten = vi.fn();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-older-server"
      recordId={N1}
      session={session}
      together={together}
      onNotWritten={onNotWritten}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Название" });
  done();
  await waitFor(() => expect(together.save).toHaveBeenCalled());
  await act(async () => save.finish("old_server"));
  await waitFor(() => expect(onNotWritten).toHaveBeenLastCalledWith("old_server"));
});

test("the answer to a shared save closes no other editor and drops no newer draft (read-22 editor-4)", async () => {
  const { together, save } = savedShared();
  const { session, done } = onPage();
  const onQueued = vi.fn();
  const { unmount } = await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), body: "общий" }}
      draftKey="shared-later"
      recordId={N1}
      session={session}
      together={together}
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Название" });
  done();
  await waitFor(() => expect(together.save).toHaveBeenCalled());
  unmount();
  await act(async () => {}); // the same record is opened again and typed in meanwhile
  saveDraft("shared-later", { ...emptyDraft(), body: "новый" });
  expect(landing(N1.slice(4))).toBe(true); // the pencil waits for this save as for a plain one
  await act(async () => save.finish("saved"));
  await waitFor(() => expect(landing(N1.slice(4))).toBe(false));
  expect(loadDraft("shared-later")).toMatchObject({ body: "новый" });
  expect(onQueued).not.toHaveBeenCalled();
});

/** The editor of a record beside its text shared with Борис (n 2); sent — what this screen (n 1) says to the room. */
async function besideBoris(
  over: Partial<Together> = {},
  props: Partial<RecordEditorProps> = {},
  inRoom: Record<string, unknown> = {},
) {
  const base = { kind: "note", label: { ru: "Мачта" }, basis: "author", body: { ru: "до общего" } };
  const again: Again = { draw: () => {} };
  const sent: Record<string, unknown>[] = [];
  const shared = new SharedText({
    crystal: "c",
    record: "r",
    room: "R",
    key: "K",
    me: { name: "Анна", color: "#000", colorLight: "#0003" },
    slot: "ru",
    from: () => base,
    fromId: () => "rev5",
    onChange: () => again.draw(),
    post: async (body) => {
      sent.push(body);
      return { ok: true, status: 200, json: null };
    },
  });
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "общий #отвес");
  shared.receive("room.open", {
    room: "R",
    origin: "O",
    update: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc))),
    version: 1,
    base: 5,
    base_id: "rev5",
    slot: "ru",
    fields: { kind: "note", label: { ru: "Мачта" }, basis: "author", ...inRoom },
    you: 1,
    people: [
      { uid: "a", name: "Анна", n: 1, color: 0 },
      { uid: "b", name: "Борис", n: 2, color: 1 },
    ],
  });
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
    save: vi.fn().mockResolvedValue("saved"),
    keep: () => true,
    dropCopy: vi.fn(),
    refused: null,
    unsaved: null,
    ...over,
  } as unknown as Together;
  const { session, done } = onPage(props.base ?? base);
  const editor = {
    initial: { ...emptyDraft(), label: "Мачта", body: "до общего" },
    draftKey: "beside-boris",
    recordId: N1,
    base,
    session,
    together,
    onQueued: vi.fn(),
    onCancel: vi.fn(),
    ...props,
  };
  await renderWithApp(<Drawn again={again} editor={editor} />);
  const title = await screen.findByRole("textbox", { name: "Название" });
  const fold = await screen.findByRole("button", { name: /^(Все поля|Свернуть)$/ });
  if (fold.getAttribute("aria-expanded") === "false") fireEvent.click(fold);
  const room = (event: string, data: Record<string, unknown>) =>
    act(() => shared.receive(event, { room: "R", ...data }));
  const sets = () => sent.filter((b) => b.type === "room.set").map((b) => [b.key, b.value]);
  const [onCancel, onQueued] = [vi.mocked(editor.onCancel), vi.mocked(editor.onQueued)];
  return { shared, together, title, room, sets, sent, done, onCancel, onQueued };
}

/** An editor drawn again with every change of its shared text, as useTogether does it. */
function Drawn({ again, editor }: { again: Again; editor: RecordEditorProps }) {
  const [, setN] = useState(0);
  again.draw = () => setN((n) => n + 1);
  return <RecordEditor {...editor} />;
}

test("the words a room of 0.1.0a19 keeps beside its text are read under it", async () => {
  const { shared } = await besideBoris({}, {}, { description: { ru: "Фундамент свайный" } });
  const part = await screen.findByRole("region", { name: "Описание" });
  expect(await within(part).findByText("Фундамент свайный")).toBeInTheDocument();
  expect(within(part).queryByRole("textbox")).toBeNull();
  expect(shared.text.toString()).toBe("общий #отвес"); // the room's text stays as the others have it
  shared.leave();
});

test("the two texts of a deviation keep their names in writing", async () => {
  const words = { body: { ru: "Анкер не встал" }, description: { ru: "Перенесли на 200 мм" } };
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("deviation"), body: "Анкер не встал" }}
      base={{ kind: "deviation", ...words }}
      recordId={N1}
      draftKey="deviation-words"
      session={onPage().session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  const part = await screen.findByRole("textbox", { name: "Решили" });
  expect(part).toHaveValue("Перенесли на 200 мм");
  fireEvent.change(part, { target: { value: "Поставили второй" } });
  await waitFor(() =>
    expect(loadDraft("deviation-words")).toMatchObject({
      decided: "Поставили второй",
      slots: { description: "ru" },
    }),
  );
  toggleSource();
  await screen.findByLabelText("Исходник записи");
  toggleSource();
  expect(await screen.findByRole("textbox", { name: "Решили" })).toHaveValue("Поставили второй");
  expect(screen.getByRole("heading", { name: "Что не так" })).toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Все поля" }));
  await user.click(await screen.findByRole("button", { name: /^Вид:/ }));
  await user.click(await screen.findByRole("button", { name: "Заметка" }));
  expect(screen.queryByRole("textbox", { name: "Решили" })).toBeNull();
  const text = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  const joined = "Анкер не встал\n\nПоставили второй";
  await waitFor(() => expect(text?.state.doc.toString()).toBe(joined));
  expect(loadDraft("deviation-words")).toMatchObject({ kind: "note", body: joined });
  expect(loadDraft("deviation-words")?.decided).toBeUndefined();
});

// typed: in the other language, before the shared text opened
test.each([
  ["", "общий #отвес\n\nЗаменили\n\nReplaced", ""],
  ["Leaks", "общий #отвес\n\nЗаменили", "Leaks\n\nReplaced"],
])("the decision moves into the live text as soon as the kind changes (%j)", async (typed, live, beside) => {
  const words = { ru: "Заменили", en: "Replaced" };
  const base = { kind: "deviation", body: { ru: "до общего" }, description: words };
  const initial = fromPayload(base, undefined, "atom");
  const fields = { kind: base.kind, description: words };
  const { shared } = await besideBoris({}, { initial, base }, fields);
  if (typed) shared.beside = { slot: "en", text: typed };
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^Вид:/ }));
  await user.click(await screen.findByRole("button", { name: "Заметка" }));
  expect(shared.text.toString()).toBe(live);
  expect(shared.beside?.text ?? "").toBe(beside);
  shared.leave();
});

// aside: the own «Решили» that gave way before, and waits for the choice
test.each([
  [undefined, "Новое"],
  [{ ru: "Своё" }, "Своё"],
])("«Решили» another types after the kind changed here is read under the text (%j)", async (aside, said) => {
  const words = { ru: "Закрыли" };
  const base = { kind: "deviation", body: { ru: "до общего" }, description: words };
  const initial = fromPayload(base, undefined, "atom");
  const onAlone = vi.fn();
  const inRoom = { kind: base.kind, description: words };
  const { shared, room } = await besideBoris({}, { initial, base, onAlone }, inRoom);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^Вид:/ }));
  await user.click(await screen.findByRole("button", { name: "Заметка" }));
  expect(screen.queryByRole("region", { name: "Описание" })).toBeNull();
  room("room.set", { key: "description", value: { ru: "Новое" }, version: 2, from: 2 });
  const part = await screen.findByRole("region", { name: "Описание" });
  expect(await within(part).findByText("Новое")).toBeInTheDocument();
  if (aside) shared.aside.description = aside;
  act(() => shared.end("closed"));
  await waitFor(() => expect(onAlone).toHaveBeenCalledTimes(1));
  // the words wait there for their place in the text (upgraded)
  const left = { kind: "note", body: "общий #отвес\n\nЗакрыли", decided: said };
  expect(loadDraft("beside-boris")).toMatchObject(left);
  shared.leave();
});

test("the other language of a kept copy stays out of the room and the draft taken out of it", async () => {
  const body = { ru: "до общего", en: "Leak" };
  const copied = { body, label: { ru: "Мачта", en: "Mast" } };
  const joined = { said: [], was: [], texts: body };
  const initial = { ...emptyDraft(), label: "Мачта", body: body.ru, copied, joined };
  const onAlone = vi.fn();
  const { shared, title } = await besideBoris({}, { initial, onAlone }, { body: { en: "Leak at the seam" } });
  await userEvent.setup().type(title, " М-2");
  expect(loadDraft("beside-boris")?.session?.state).toBe("shared");
  expect(loadDraft("beside-boris")?.copied).toBeUndefined();
  act(() => shared.end("closed"));
  await waitFor(() => expect(onAlone).toHaveBeenCalledTimes(1));
  const left = loadDraft("beside-boris");
  expect(left).toMatchObject({ revision: 5, label: "Мачта М-2", body: "общий #отвес" });
  expect(left?.copied).toBeUndefined();
  expect(left?.joined?.texts).toBeUndefined();
  shared.leave();
});

test("the texts of a joining are left with what another changed in them", async () => {
  const joined = { said: [], was: [], texts: { ru: "до общего", en: "Leak" } };
  const initial = { ...emptyDraft(), label: "Мачта", body: "до общего", joined };
  const onAlone = vi.fn();
  const en = "Leak at the seam";
  const { shared, title } = await besideBoris({}, { initial, onAlone }, { body: { en } });
  await userEvent.setup().type(title, " М-2");
  act(() => shared.end("closed"));
  await waitFor(() => expect(onAlone).toHaveBeenCalledTimes(1));
  expect(loadDraft("beside-boris")?.joined?.texts).toEqual({ ru: "общий #отвес", en });
  shared.leave();
});

test("a field another is in has their name and waits until they leave it (spec-28 live-4)", async () => {
  const { shared, title, room } = await besideBoris();
  expect(title).not.toHaveAttribute("readonly");
  room("room.people", { held: { label: 2, summary_plain: 2 } });
  expect(title).toHaveAttribute("readonly");
  expect(screen.getAllByText("Борис")).toHaveLength(2);
  expect(screen.getByLabelText("Суть").closest("[inert]")).not.toBeNull();
  room("room.people", { held: {} });
  expect(title).not.toHaveAttribute("readonly");
  expect(screen.queryByText("Борис")).toBeNull();
  expect(screen.getByLabelText("Суть").closest("[inert]")).toBeNull();
  shared.leave();
});

test("a value another set stands in the form; the ordinary draft has only what was typed here (spec-28 live-4)", async () => {
  const { shared, title, room, sets } = await besideBoris();
  room("room.set", { key: "label", value: { ru: "Борино" }, version: 2, from: 2 });
  expect(title).toHaveValue("Борино");
  await userEvent.setup().type(screen.getByLabelText("Суть"), "своё");
  await waitFor(() => expect(loadDraft("beside-boris")).toMatchObject({ label: "Мачта", summary: "своё" }));
  await waitFor(() => expect(sets()).toEqual([["summary_plain", { ru: "своё" }]]));
  shared.leave();
});

test("both changed the title: both values are shown, the own one is kept over «Готово» (spec-28 live-2)", async () => {
  const user = userEvent.setup();
  const { shared, together, title, room, sets, done, onCancel } = await besideBoris();
  await user.type(title, " М-2");
  room("room.set", { key: "label", value: { ru: "Борино" }, version: 2, from: 2 });
  expect(title).toHaveValue("Мачта М-2"); // never taken away under the hand
  await user.click(screen.getByLabelText("Суть"));
  expect(await screen.findByRole("radio", { name: /^Моё\s*Мачта М-2$/ })).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: /^Сейчас\s*Борино$/ })).toBeChecked();
  expect(title).toHaveValue("Борино");
  done();
  await waitFor(() => expect(together.save).toHaveBeenCalled());
  await waitFor(() => expect(title.closest("[inert]")).toBeNull());
  expect(onCancel).not.toHaveBeenCalled(); // the choice is still to be made
  expect(loadDraft("beside-boris")).toMatchObject({ label: "Мачта М-2" }); // not lost with the page either
  expect(sets()).toEqual([]);
  await user.click(screen.getByRole("radio", { name: /^Моё\s*Мачта М-2$/ }));
  await waitFor(() => expect(title).toHaveValue("Мачта М-2"));
  // the #tag of the text went into its field with «Готово», and to the others beside the title
  expect(sets()).toContainEqual(["label", { ru: "Мачта М-2" }]);
  expect(screen.queryByRole("radiogroup", { name: "Название" })).toBeNull();
  shared.leave();
});

test("a #tag taken out of the field after it stood there does not come back from the text", async () => {
  const { shared, together, room, done } = await besideBoris();
  room("room.set", { key: "tags", value: ["отвес"], version: 2, from: 2 });
  room("room.set", { key: "tags", value: [], version: 3, from: 2 });
  done();
  await waitFor(() => expect(together.save).toHaveBeenCalledTimes(1));
  const payload = vi.mocked(together.save).mock.calls[0]?.[0];
  expect(payload?.tags ?? []).toEqual([]);
  shared.leave();
});

test("«Готово» writes what is in no record yet, and only leaves a text that is written", async () => {
  const save = vi.fn().mockResolvedValue("failed");
  const onNotWritten = vi.fn();
  const { shared, room, done, onCancel } = await besideBoris({ save }, { onNotWritten });
  done(); // the text of Борис is in no record yet
  await waitFor(() => expect(onNotWritten).toHaveBeenLastCalledWith("failed"));
  expect(onCancel).not.toHaveBeenCalled();
  room("room.set", { key: "tags", value: ["отвес"], version: 2, from: 2 });
  room("room.saved", { revision: 6, base_id: "rev6", version: 2, written: 2 });
  // written by another meanwhile: that press is no news any more
  await waitFor(() => expect(onNotWritten).toHaveBeenLastCalledWith(null));
  done();
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledTimes(1);
  shared.leave();
});

test("a record picked for a [[Name]] here is not in another's save: «Готово» writes it", async () => {
  const draft = { ...emptyDraft(), label: "Мачта", body: "до общего", wiki: { мачта: N1 } };
  const { shared, together, room, done } = await besideBoris({}, { initial: draft });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(shared.doc));
  doc.getText("body").insert(0, "[[Мачта]] ");
  const update = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
  room("room.set", { key: "tags", value: ["отвес"], version: 2, from: 2 });
  room("room.change", { update, version: 3, from: 2 });
  room("room.saved", { revision: 6, base_id: "rev6", version: 3, written: 3 });
  done();
  await waitFor(() => expect(together.save).toHaveBeenCalledTimes(1));
  shared.leave();
});

/** A shared text whose «О чём» waits for a record that is still typed. */
async function besideAsked(props: Partial<RecordEditorProps> = {}) {
  const key = ownDraftKey("a1");
  saveDraft(key, { ...emptyDraft(), label: "Мачта 2", wanted: { kinds: [] } });
  const asked = [{ key, label: "Мачта 2", at: "values.about" }];
  const initial = { ...emptyDraft(), label: "Мачта", body: "до общего", asked };
  const boris = await besideBoris({}, { initial, ...props });
  const chip = () => screen.queryByRole("button", { name: "«Мачта 2» ещё не записана" });
  expect(chip()).toBeVisible();
  return { ...boris, key, chip };
}

test("a shared text on the screen takes a record begun from its field, as one picked there", async () => {
  const { shared, room, sets, key, chip } = await besideAsked();
  // not while another person is in the field
  room("room.people", { held: { about: 2 } });
  act(() => layDown(key, { ref: N1, label: "Мачта 2", by: "" }));
  expect(chip()).toBeVisible();
  room("room.people", { held: {} });
  await waitFor(() => expect(chip()).toBeNull());
  await waitFor(() => expect(sets()).toContainEqual(["about", [N1]]));
  shared.leave();
});

test("a shared text is left without waiting for a record begun from its field, and says so", async () => {
  const { shared, room, done, onCancel } = await besideAsked();
  room("room.set", { key: "tags", value: ["отвес"], version: 2, from: 2 });
  room("room.saved", { revision: 6, base_id: "rev6", version: 2, written: 2 });
  done();
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  const { result } = renderHook(usePending);
  expect(result.current.map((x) => x.toast)).toContain("«Мачта 2» ещё не записана: связи нет");
  shared.leave();
});

/** A document with a bibliography typed on its page before «Писать вместе»: the abstract never leaves this computer. */
async function besideCard(over: Partial<Together> = {}, props: Partial<RecordEditorProps> = {}) {
  const bib = { type: "report", title: "Мачта" };
  const base = { kind: "document", label: { ru: "Мачта" }, basis: "author", body: { ru: "до общего" }, bib };
  const card = { bib: { ...bib, publisher: "Наука", abstract: "Свои слова" }, en: {} };
  const key = draftKey("edit", N1);
  const initial = { ...fromPayload(base, undefined, "atom"), revision: 1, card };
  const all = { initial, base, draftKey: key, ...props };
  const boris = await besideBoris(over, all, { kind: "document", bib });
  return { ...boris, base, bib, card, key };
}

test("a bibliography typed before a shared text goes after it, as an edit of its own", async () => {
  const { shared, together, room, sets, done, onQueued, base, bib, card, key } = await besideCard();
  const written = { ...base, body: { ru: "общий #отвес" }, tags: ["отвес"] };
  const seen = typedService({}, [base, written]);
  room("room.set", { key: "tags", value: ["отвес"], version: 2, from: 2 });
  done();
  await waitFor(() => expect(onQueued).toHaveBeenCalledTimes(1));
  expect(vi.mocked(together.save).mock.calls[0]?.[0]?.bib).toEqual(bib);
  expect(sets()).toEqual([]);
  const session = { state: "ended", base: { n: 2 } };
  expect(loadDraft(key)).toMatchObject({ body: "общий #отвес", card, revision: 2, session });
  await waitFor(() => expect(wayOf(N1.slice(4))).toBe("waits"));
  await act(async () => flushAll());
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]).toMatchObject({ base_revision: 2, payload: { ...written, bib: card.bib } });
  shared.leave();
});

test("left beside another's bibliography, the typed one waits over the text it began from", async () => {
  const { shared, room, sets, onCancel, bib, card, key } = await besideCard();
  room("room.saved", { revision: 6, base_id: "rev6", version: 1, written: 1, by: "Борис" });
  room("room.set", { key: "bib", value: { ...bib, publisher: "Мир" }, version: 2, from: 2 });
  await userEvent.setup().keyboard("{Escape}");
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  expect(loadDraft(key)).toMatchObject({ card, revision: 1, session: { state: "held", base: { n: 1 } } });
  expect(sets()).toEqual([]);
  shared.leave();
});

test("a title typed just before Esc goes to the others, and nothing is asked", async () => {
  const { shared, title, sets, onCancel } = await besideBoris();
  await userEvent.setup().type(title, " М-2{Escape}");
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  expect(sets()).toEqual([["label", { ru: "Мачта М-2" }]]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  shared.leave();
});

test("left with others in the room: the page has the text on the screen, a title that could not go too", async () => {
  const user = userEvent.setup();
  const { shared, title, room, onCancel } = await besideBoris();
  await user.type(title, " М-2");
  room("room.people", { held: { label: 2 } });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  expect(loadDraft("beside-boris")).toMatchObject({
    label: "Мачта М-2",
    body: "общий #отвес",
    revision: 5,
    session: { state: "held", room: { id: "R", others: true } },
  });
  shared.leave();
});

test("another wrote the text with what was changed here: the ordinary draft goes", async () => {
  const { shared, title, room, sets } = await besideBoris();
  await userEvent.setup().type(title, " М-2");
  await waitFor(() => expect(sets()).toHaveLength(1));
  expect(loadDraft("beside-boris")).toMatchObject({ label: "Мачта М-2" });
  room("room.set", { key: "label", value: { ru: "Мачта М-2" }, version: 2, from: 1 });
  room("room.saved", { revision: 6, base_id: "rev6", version: 2, written: 2 });
  await waitFor(() => expect(loadDraft("beside-boris")).toBeFalsy());
  shared.leave();
});

/** One letter of the text, taken by the server and back. */
async function typeLetter({ shared, room, sent }: Awaited<ReturnType<typeof besideBoris>>, version: number) {
  const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  if (!view) throw new Error("Missing CodeMirror editor");
  act(() => view.dispatch({ changes: { from: 0, insert: "и" }, userEvent: "input.type" }));
  await waitFor(() => expect(shared.dirty).toBe(false));
  const { update } = sent.findLast((b) => b.type === "room.change") ?? {};
  room("room.change", { update, version, from: 1 });
}

test("another wrote everything typed here: leaving keeps nothing over the record", async () => {
  const boris = await besideBoris();
  await typeLetter(boris, 2);
  boris.room("room.saved", { revision: 6, base_id: "rev6", version: 2, written: 2, by: "Борис" });
  await userEvent.setup().keyboard("{Escape}");
  await waitFor(() => expect(boris.onCancel).toHaveBeenCalledTimes(1));
  expect(loadDraft("beside-boris")).toBeNull();
  boris.shared.leave();
});

test("a letter typed after another wrote the text stays on the page, over the new revision", async () => {
  const boris = await besideBoris();
  await typeLetter(boris, 2);
  boris.room("room.saved", { revision: 6, base_id: "rev6", version: 2, written: 2, by: "Борис" });
  await typeLetter(boris, 3);
  boris.room("room.people", { people: [{ uid: "a", name: "Анна", n: 1, color: 0 }], held: {} });
  await userEvent.setup().keyboard("{Escape}");
  await waitFor(() => expect(boris.onCancel).toHaveBeenCalledTimes(1));
  expect(loadDraft("beside-boris")).toMatchObject({
    body: "ииобщий #отвес",
    revision: 6,
    session: { state: "held", room: { id: "R" } },
  });
  boris.shared.leave();
});

test("another saved without my title: it stays on the page until I choose", async () => {
  const user = userEvent.setup();
  const { shared, title, room, onCancel } = await besideBoris();
  await user.type(title, " М-2");
  room("room.set", { key: "label", value: { ru: "Борино" }, version: 2, from: 2 });
  await user.click(screen.getByLabelText("Суть"));
  await screen.findByRole("radio", { name: /^Моё\s*Мачта М-2$/ });
  room("room.saved", { revision: 6, base_id: "rev6", version: 2, written: 2, by: "Борис" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  expect(loadDraft("beside-boris")).toMatchObject({ label: "Мачта М-2", session: { state: "held" } });
  shared.leave();
});

test("a kind in the source without the waiting field names the link it cannot take", async () => {
  const key = ownDraftKey("b1");
  const asked = [{ key, label: "Опора", at: "values.about" }];
  saveDraft(key, { ...emptyDraft(), label: "Опора" });
  await renderWithApp(
    <RecordEditor
      draftKey="source-kind"
      session={onPage().session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
      initial={{ ...emptyDraft(), label: "Мачта", asked }}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  toggleSource();
  const source = await screen.findByLabelText("Исходник записи");
  await waitFor(() => expect(source).toHaveTextContent("kind: note"));
  const view = EditorView.findFromDOM(source);
  if (!view) throw new Error("Missing editor");
  const from = view.state.doc.toString().indexOf("note");
  act(() => view.dispatch({ changes: { from, to: from + 4, insert: "artifact" }, userEvent: "input.type" }));
  toggleSource();
  await waitFor(() => expect(loadDraft("source-kind")?.kind).toBe("artifact"));
  expect(loadDraft("source-kind")?.asked).toBeUndefined();
  const { result } = renderHook(usePending);
  expect(result.current.map((x) => x.toast)).toContain("Нет поля для связи с «Опора»");
  expect(loadDraft(key)?.label).toBe("Опора");
});

test("a property the source does not show stays after it", async () => {
  const extra = [
    { property: "source", label: "Source", value: "Справочник" },
    { property: "height", label: "Высота", value: "", was: { property: "height" } },
    { property: "maturity", label: "Зрелость", value: "росток" },
  ];
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), label: "Мачта", extra }}
      draftKey="source-own"
      session={onPage().session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  await screen.findByRole("textbox", { name: "Текст записи" });
  toggleSource();
  const src = await screen.findByLabelText("Исходник записи");
  await waitFor(() => expect(src).toHaveTextContent("maturity: росток"));
  expect(src).not.toHaveTextContent("Справочник");
  const view = EditorView.findFromDOM(src);
  if (!view) throw new Error("Missing editor");
  const at = view.state.doc.toString().indexOf("росток");
  act(() => view.dispatch({ changes: { from: at, to: at + 6, insert: "побег" }, userEvent: "input.type" }));
  toggleSource();
  const typed = [...extra.slice(0, 2), { ...extra[2], value: "побег" }];
  await waitFor(() => expect(loadDraft("source-own")).toMatchObject({ extra: typed, removed: [] }));
});

test.each<Ended>(["closed", "read_only", "record_closed", "other_tab", "not_together"])(
  "a shared text that is over (%s) goes on as an ordinary one, with every letter of it",
  async (why) => {
    const user = userEvent.setup();
    const onAlone = vi.fn();
    const { shared, title, room } = await besideBoris({}, { onAlone });
    const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
    act(() => view?.dispatch({ changes: { from: 0, insert: "Наш " }, userEvent: "input.type" }));
    await user.type(title, " М-2");
    // the own title gave way to the one of another, and waits for the choice
    room("room.set", { key: "label", value: { ru: "Борино" }, version: 2, from: 2 });
    await user.type(screen.getByLabelText("Суть"), "своё");
    await waitFor(() => expect(title).toHaveValue("Борино"));
    expect(onAlone).not.toHaveBeenCalled();
    act(() => shared.end(why));
    await waitFor(() => expect(onAlone).toHaveBeenCalledTimes(1));
    expect(onAlone).toHaveBeenCalledWith(why, null);
    const left = loadDraft("beside-boris");
    const words = { label: "Мачта М-2", summary: "своё", body: "Наш общий #отвес" };
    expect(left).toMatchObject({ ...words, revision: 5 });
    expect(left?.session).toMatchObject({ state: "typing", base: { id: "rev5", n: 5 } });
    expect(left?.session?.gone).toBe(why === "record_closed" ? true : undefined);
    shared.leave();
  },
);

test("a shared text that is over while it is written: the answer first, then the ordinary text", async () => {
  let answer = (_: string) => {};
  const save = vi.fn(
    () =>
      new Promise((r) => {
        answer = r;
      }),
  );
  const onAlone = vi.fn();
  const { shared, title, done } = await besideBoris({ save } as unknown as Partial<Together>, { onAlone });
  await userEvent.setup().type(title, " М-2");
  done();
  await waitFor(() => expect(save).toHaveBeenCalled());
  act(() => shared.end("closed"));
  expect(onAlone).not.toHaveBeenCalled();
  await act(async () => answer("failed"));
  // the caret stood behind the last letter of the title
  await waitFor(() => expect(onAlone).toHaveBeenCalledWith("closed", "Мачта М-2".length));
  const left = { label: "Мачта М-2", body: "общий #отвес", session: { state: "typing" } };
  expect(loadDraft("beside-boris")).toMatchObject(left);
  shared.leave();
});

test("a field that waits for its record goes on with the text of an ended room", async () => {
  const onAlone = vi.fn();
  const { shared, key } = await besideAsked({ onAlone });
  act(() => shared.end("closed"));
  await waitFor(() => expect(onAlone).toHaveBeenCalledTimes(1));
  const left = { asked: [{ key, at: "values.about" }], body: "общий #отвес", session: { state: "typing" } };
  expect(loadDraft("beside-boris")).toMatchObject(left);
  shared.leave();
});

test("the bibliography typed before «Писать вместе» goes on with the text of an ended room", async () => {
  const onAlone = vi.fn();
  const { shared, card, key } = await besideCard({}, { onAlone });
  act(() => shared.end("read_only"));
  await waitFor(() => expect(onAlone).toHaveBeenCalledTimes(1));
  expect(loadDraft(key)).toMatchObject({ card, body: "общий #отвес", session: { state: "typing" } });
  shared.leave();
});

test.each(["Ctrl+Enter", "Esc", "a link"])(
  "where one may not write any more %s sends nothing and keeps every letter",
  async (way) => {
    const user = userEvent.setup();
    const seen = typedService();
    const key = draftKey("edit", N1);
    const { unmount } = await renderWithApp(
      <RecordEditor
        initial={{ ...emptyDraft(), label: "Мачта", body: "текст" }}
        base={{ kind: "note", label: { ru: "Мачта" }, body: { ru: "текст" } }}
        draftKey={key}
        recordId={N1}
        // one's own crystal sends what is left: here nothing goes
        session={{ ...onPage().session, seen: false }}
        lost="closed"
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await user.type(await screen.findByRole("textbox", { name: "Название" }), " М-2");
    const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
    act(() => view?.dispatch({ changes: { from: 5, insert: " «ё» — ½" }, userEvent: "input.type" }));
    if (way === "Ctrl+Enter") fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    else if (way === "Esc") fireEvent.keyDown(window, { key: "Escape" });
    else unmount();
    const left = { label: "Мачта М-2", body: "текст «ё» — ½", session: { state: "held" } };
    await waitFor(() => expect(loadDraft(key)).toMatchObject(left));
    await act(async () => flushAll());
    expect(seen.sent).toHaveLength(0);
    expect(wayOf(N1.slice(4))).toBeNull();
  },
);

test("the title over a bibliography is typed like any other, and only read in a shared text", async () => {
  const base = { kind: "document", label: { ru: "Ветер" }, bib: { type: "document", title: "Ветер" } };
  const alone = await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(), kind: "document", label: "Ветер" }}
      recordId="atm:0190f0a0-0000-7000-8000-000000000001"
      base={base}
      draftKey="card-title"
      session={onPage().session}
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(await screen.findByRole("textbox", { name: "Название" })).not.toHaveAttribute("readonly");
  alone.unmount();
  // a server of 0.1.0a19 names the document by its bibliography again
  const { shared, title } = await besideBoris({}, { base });
  expect(title).toHaveAttribute("readonly");
  shared.leave();
});
