// Real record, microphone controls, editor, save queue and keys. No device or model.
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../../api/queries";
import { useHotkeys } from "../../../app/keys";
import { MAIN_CRYSTAL } from "../../../mocks/db";
import { problem } from "../../../mocks/documents";
import session from "../../../mocks/fixtures/session.json";
import templates from "../../../mocks/fixtures/templates.json";
import { server } from "../../../mocks/node";
import { rightsMock } from "../../../mocks/rights";
import { resetSpeech } from "../../../mocks/speech";
import { connectTeam, TEAM, TEAM_NAME } from "../../../mocks/team";
import { R, VERSIONED, versionsMock } from "../../../mocks/versions";
import { renderWithApp } from "../../../test/render";
import { N1, typedService } from "../../../test/typedService";
import { SharedText } from "../../live/collab";
import * as rooms from "../../live/Together";
import { ASIDE, draftKey, keysOf, loadDraft, saveDraft } from "../../write/drafts";
import { fromPayload } from "../../write/proposal";
import { touch } from "../../write/session";
import { sourceOf } from "../../write/source";
import { flushAll, resetQueue } from "../../write/submitQueue";
import { UndoToasts } from "../../write/UndoToast";
import { RecordPage } from "../RecordPage";
import { current, inEditor, type Writing } from "./text";

vi.mock("../../speech/audio", () => ({ pcmWav: async (sound: Blob) => sound, recordingSeconds: 180 }));

const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
const order = "Замени двенадцать на четырнадцать";
const title = "План";
const text = "🌿 Спуск 12 м. Не спешить.\n\nСверить карту.";
const key = draftKey("edit", N1);
const home = { id: MAIN_CRYSTAL, name: "Основной" };
const cloud = { id: TEAM, name: TEAM_NAME };
const payload = (body: string) => ({
  kind: "note",
  label: { ru: title },
  body: { ru: body },
  basis: "author",
});
const asked = vi.fn();
let recorder: { stop: () => void; onerror?: () => void; onstop?: () => void };
const broken = "Запись прервалась. Конец не записан.";
const answer = { edits: [{ before: "12", after: "14" }], numbers: ["12 → 14"], negations: [] };
const spoken = "/api/v1/records/:ref/spoken";

function pause() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

function delayForms() {
  const { gate, release } = pause();
  server.use(
    http.get("/api/v1/templates", async () => {
      await gate;
      return HttpResponse.json(templates);
    }),
  );
  return release;
}

function Page({ of = N1, at }: { of?: string; at?: string }) {
  useHotkeys({ focusSearch: () => {} });
  return (
    <>
      <RecordPage recordRef={of} view={at ? "versions" : undefined} at={at} />
      <UndoToasts />
    </>
  );
}

beforeEach(() => {
  const getUserMedia = async () => ({ getTracks: () => [{ stop: () => {} }] });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  vi.stubGlobal("OfflineAudioContext", class {});
  vi.stubGlobal(
    "MediaRecorder",
    class {
      state = "inactive";
      mimeType = "audio/webm";
      onstop?: () => void;
      onerror?: () => void;
      ondataavailable?: (event: { data: Blob }) => void;
      start() {
        this.state = "recording";
        recorder = this;
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["sound"]) });
        this.onstop?.();
      }
    },
  );
  server.use(
    http.post("/api/v1/speech/transcribe", () => HttpResponse.json({ text: order, language: "ru" })),
    http.post(spoken, async ({ request }) => {
      asked(await request.json());
      return HttpResponse.json(answer);
    }),
  );
});

afterEach(async () => {
  cleanup();
  await act(async () => {});
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(navigator, "mediaDevices", original);
  else Reflect.deleteProperty(navigator, "mediaDevices");
  asked.mockClear();
  resetQueue();
  localStorage.clear();
});

async function open({ body = text, crystal = home, model = true, fields = {} } = {}) {
  const seen = typedService({ crystal }, [{ ...payload(body), ...fields }]);
  const agent = {
    slot: "linker",
    client: "own",
    model: "example",
    source: "settings",
    available: model,
    connected: model,
    reason: model ? null : "agent_not_connected",
  };
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        enabled: model,
        paused: false,
        independent_review: false,
        activity: { state: model ? "idle" : "disconnected", reason: null },
        agents: [agent],
      }),
    ),
  );
  const app = await renderWithApp(<Page />, `/atom/${N1}`);
  await screen.findByRole("heading", { name: title, level: 1 });
  await waitFor(() => expect(document.querySelector(".rec__text p")).not.toBeNull());
  return { ...app, seen };
}
const say = () => fireEvent.keyDown(window, { code: "KeyR", key: "к", ctrlKey: true });
const press = (key: string) => fireEvent.keyDown(window, { code: key, key });
const editor = async (name = "Текст записи") => {
  const body = await screen.findByRole("textbox", { name });
  const view = EditorView.findFromDOM(body);
  if (!view) throw new Error("Missing editor");
  return view;
};
const undo = (view: EditorView) =>
  fireEvent.keyDown(view.contentDOM, { key: "z", code: "KeyZ", ctrlKey: true });
const select = () => {
  // A number and its unit stand in an element of their own.
  const words = document.querySelector(".rec__text p");
  const nodes = words && document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
  while (nodes?.nextNode()) {
    const node = nodes.currentNode;
    const at = node.nodeValue?.indexOf("12") ?? -1;
    if (at < 0) continue;
    document.getSelection()?.setBaseAndExtent(node, at, node, at + 2);
    const from = text.indexOf("12");
    return [from, from + 2];
  }
  throw new Error("Missing text");
};

test("a selection after an emoji reaches the panel in UTF-16, Enter saves only after the marks", async () => {
  connectTeam();
  const { seen } = await open({ crystal: cloud }); // Catalyst only reads
  const selection = select();
  expect(say()).toBe(false);
  await screen.findByText("Что изменить?");
  expect(say()).toBe(false);
  expect(asked).not.toHaveBeenCalled();
  press("Enter");
  await screen.findByText("12 → 14");
  expect(asked).toHaveBeenCalledWith({ title, text, order, language: "ru", selection });
  expect(asked).toHaveBeenCalledOnce();
  await waitFor(() => expect(document.querySelector(".voice-preview ins[data-at]")).toHaveTextContent("14"));
  expect(document.querySelector(".voice-preview del")).toHaveTextContent("12");
  expect(loadDraft(key)).toBeNull();
  press("Enter");
  await screen.findByText("Текст заменён");
  expect(seen.sent).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(document.querySelector(".rec__text p")).toHaveTextContent("Спуск 12 м."));
  expect(loadDraft(key)).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(document.querySelector(".rec__text p")).toHaveTextContent("Спуск 14 м."));
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.packets[0]).toMatchObject({ reason: "voice" });
  expect(seen.sent[0]?.payload.body).toEqual({ ru: text.replace("12", "14") });
});

test.each(["12 м", "**12 метров до берега**"])("one mark can show both edits in %s", async (phrase) => {
  await open({ body: `Длина ${phrase}. Проверить **завтра**.` });
  const before = phrase === "12 м" ? "м" : "берега";
  const edits = [...answer.edits, { before, after: before === "м" ? "км" : "дома" }];
  server.use(http.post(spoken, () => HttpResponse.json({ ...answer, edits })));
  say();
  await screen.findByText("Что изменить?");
  press("Enter");
  await waitFor(() => expect(document.querySelector(".voice-preview ins[data-at]")).toHaveTextContent("14"));
  expect(document.querySelector(".voice-preview__plain")).toBeNull();
  expect(document.querySelector(".voice-preview")).not.toHaveTextContent("**");
});

test("an edit with no mark shows the source even beside a visible edit", async () => {
  await open({ body: "## Длина\n\nПроверить 12 метров." });
  const edits = [{ before: "##", after: "###" }, ...answer.edits];
  server.use(http.post(spoken, () => HttpResponse.json({ ...answer, edits })));
  say();
  await screen.findByText("Что изменить?");
  press("Enter");
  await waitFor(() => expect(document.querySelector(".voice-preview__plain ins")).toHaveTextContent("###"));
});

test("Tab changes dictation into an order over the draft, both warnings are spoken, one undo", async () => {
  const { seen } = await open();
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  const view = await editor();
  const typed = text + " Завтра.";
  act(() => view.dispatch({ changes: { from: text.length, insert: " Завтра." }, userEvent: "input.type" }));
  server.use(
    http.post(spoken, async ({ request }) => {
      asked(await request.json());
      const edits = [
        { before: "Не спешить", after: "Спешить" },
        { before: "Сверить", after: "Не сверять" },
      ];
      return HttpResponse.json({ edits, numbers: [], negations: ["lost", "added"] });
    }),
  );
  say();
  await screen.findByText("Диктуйте");
  const modes = document.querySelector(".voice__modes");
  const mark = modes?.querySelector(".chosen-mark");
  expect(mark).toBeInTheDocument();
  expect(modes).not.toHaveTextContent("·");
  expect(screen.getByRole("button", { name: "Вставить", pressed: true })).toHaveAttribute(
    "data-pill-key",
    "insert",
  );
  expect(press("Tab")).toBe(false);
  await screen.findByText("Что изменить?");
  expect(modes?.querySelector(".chosen-mark")).toBe(mark);
  expect(screen.getByRole("button", { name: "Изменить", pressed: true })).toHaveAttribute(
    "data-pill-key",
    "change",
  );
  press("Enter");
  await screen.findByText("убрано «не» · добавлено «не»");
  expect(asked).toHaveBeenCalledWith(expect.objectContaining({ text: typed }));
  const here = () => document.querySelector(".voice-preview [data-at]");
  await waitFor(() => expect(here()).not.toBeNull());
  const first = here();
  press("ArrowDown");
  expect(here()).not.toBe(first);
  press("ArrowUp");
  expect(here()).toBe(first);
  expect(view.state.doc.toString()).toBe(typed);
  press("Enter");
  const changed = typed.replace("Не спешить", "Спешить").replace("Сверить", "Не сверять");
  expect(view.state.doc.toString()).toBe(changed);
  undo(view);
  expect(view.state.doc.toString()).toBe(typed);
  expect(seen.sent).toEqual([]);
});

test.each(["no model", "deny", "private"])("only dictation, at the marked words: %s", async (why) => {
  connectTeam();
  if (why === "deny") rightsMock.state.server.set(TEAM, "deny");
  const body = why === "private" ? text + "\n\n<private>Дальше" : text;
  await open({ body, crystal: cloud, model: why !== "no model" });
  select();
  say();
  const view = await editor();
  await screen.findByText("Диктуйте");
  expect(screen.queryByRole("button", { name: "Изменить" })).toBeNull();
  press("Enter");
  await waitFor(() => expect(view.state.doc.toString()).toBe(body.replace("12", order)));
  undo(view);
  expect(view.state.doc.toString()).toBe(body);
  expect(asked).not.toHaveBeenCalled();
});

test("a kept draft opens first, Esc leaves the proposal out of it and the editor open", async () => {
  const body = "Высота 12 м.";
  saveDraft(key, { ...fromPayload(payload(body), undefined, "atom"), revision: 1 });
  await open();
  say();
  const view = await editor();
  await screen.findByText("Что изменить?");
  press("Enter");
  await screen.findByText("12 → 14");
  expect(asked).toHaveBeenCalledWith(expect.objectContaining({ text: body }));
  press("Escape");
  expect(view.dom.isConnected).toBe(true);
  expect(view.state.doc.toString()).toBe(body);
  expect(loadDraft(key)?.body).toBe(body);
});

test("dictation follows the caret past new letters without replacing newly marked words", async () => {
  await open({ model: false });
  say();
  const view = await editor();
  await screen.findByText("Диктуйте");
  press("Enter");
  await waitFor(() => expect(view.state.doc.toString()).toBe(text + " " + order));
  await userEvent.click(screen.getByRole("button", { name: "Сказать" }));
  await screen.findByText("Диктуйте");
  act(() => view.dispatch({ changes: { from: 0, insert: "Потом. " }, selection: { anchor: 0, head: 6 } }));
  press("Enter");
  await waitFor(() => expect(view.state.doc.toString()).toBe(`Потом. ${order} ${text} ${order}`));
  undo(view);
  expect(view.state.doc.toString()).toBe("Потом. " + text + " " + order);
  expect(asked).not.toHaveBeenCalled();
});

test.each(["Done", "Ctrl", "Command"])("%s waits for the dictation and saves once", async (how) => {
  const { seen } = await open({ model: false });
  const { gate, release } = pause();
  server.use(
    http.post("/api/v1/speech/transcribe", async () => {
      await gate;
      return HttpResponse.json({ text: order, language: "ru" });
    }),
  );
  say();
  const view = await editor();
  await screen.findByText("Диктуйте");
  const done = async () => {
    if (how === "Done") return userEvent.click(screen.getByRole("button", { name: "Готово" }));
    const key = { key: "Enter", code: "Enter", ctrlKey: how === "Ctrl", metaKey: how === "Command" };
    fireEvent.keyDown(view.contentDOM, key);
  };
  try {
    if (how === "Command") press("Enter");
    else await done();
    await waitFor(() => expect(document.querySelector(".voice__words")).toHaveTextContent("Распознаётся…"));
    await done();
    expect(view.dom.isConnected).toBe(true);
    expect(seen.sent).toEqual([]);
  } finally {
    release();
  }
  await screen.findByText("Сохранено");
  expect(view.dom.isConnected).toBe(false);
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]?.payload.body).toEqual({ ru: text + " " + order });
  expect(seen.packets[0]).not.toHaveProperty("reason");
});

test("words land under an open window and wait only for the lock of a save", async () => {
  await open({ model: false });
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  const view = await editor();
  act(() => view.dispatch({ selection: { anchor: text.length } }));
  const fields = view.dom.closest(".editor__fields");
  if (!fields?.parentElement) throw new Error("Missing form");
  for (const over of [fields.parentElement, fields]) {
    say();
    await screen.findByText("Диктуйте");
    over.setAttribute("inert", "");
    const before = view.state.doc.toString();
    press("Enter");
    if (over === fields) {
      expect(await screen.findByRole("button", { name: "Сказать" })).toBeDisabled();
      // Past the last drawing of the strip itself: only the end of the lock may bring the words in.
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 500)));
      expect(view.state.doc.toString()).toBe(before);
      over.removeAttribute("inert");
    }
    await waitFor(() => expect(view.state.doc.toString()).toBe(`${before} ${order}`));
    over.removeAttribute("inert");
  }
});

test("Done after failed recognition offers the sound only on reopening a shared editor", async () => {
  connectTeam();
  const { gate, release } = pause();
  const shared = new SharedText({
    crystal: TEAM,
    record: N1,
    room: "R",
    key: "K",
    me: { name: "Анна", color: "#000", colorLight: "#0003" },
    slot: "ru",
    post: async () => ({ ok: true, status: 200, json: null }),
  });
  shared.receive("room.open", { room: "R", fields: { kind: "note", label: { ru: title }, basis: "author" } });
  shared.text.insert(0, text);
  const save = vi.fn(async () => {
    await gate;
    shared.mine = false;
    return "saved" as const;
  });
  const alone = rooms.useTogether;
  const room = vi.spyOn(rooms, "useTogether").mockImplementation((input) => {
    const state = alone(input);
    return input.open ? { ...state, shared, showing: true, body: text, save, keep: () => true } : state;
  });
  server.use(http.post("/api/v1/speech/transcribe", () => HttpResponse.error()));
  try {
    await open({ crystal: cloud });
    fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
    await editor();
    say();
    await screen.findByText("Диктуйте");
    const original = recorder;
    press("Enter");
    await screen.findByRole("button", { name: "Ещё раз" });
    await userEvent.click(screen.getByRole("button", { name: "Готово" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(document.querySelector(".voice")).toBeNull();
    release();
    await screen.findByRole("heading", { name: title, level: 1 });
    expect(screen.queryByText("Запись изменилась")).toBeNull();
    fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
    await screen.findByRole("button", { name: "Ещё раз" });
    expect(recorder).toBe(original);
    press("Escape");
  } finally {
    release();
    cleanup();
    room.mockRestore();
    shared.leave();
  }
});

test.each(["tab", "pagehide"])("a dictation survives %s until the editor returns", async (how) => {
  const app = await open({ model: false });
  say();
  await editor();
  await screen.findByText("Диктуйте");
  const original = recorder;
  if (how === "pagehide") fireEvent(window, new Event("pagehide"));
  app.unmount();
  await open();
  expect(screen.queryByText("Ещё раз")).toBeNull();
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  const view = await editor();
  fireEvent.click(await screen.findByRole("button", { name: "Ещё раз" }));
  await waitFor(() => expect(view.state.doc.toString()).toContain(order));
  expect(recorder).toBe(original);
  expect(asked).not.toHaveBeenCalled();
});

test("the reading shortcut offers each interrupted sound before starting another recording", async () => {
  let app = await open({ model: false });
  for (const ctrlKey of [true, false]) {
    say();
    await screen.findByText("Диктуйте");
    const original = recorder;
    // On the second visit the recorder hands over the sound only after the editor has reopened.
    const finish = original.onstop;
    if (!ctrlKey) original.onstop = undefined;
    app.unmount();
    app = await open({ model: false });
    fireEvent.keyDown(window, { code: "KeyR", ctrlKey, metaKey: !ctrlKey });
    const view = await editor();
    if (!ctrlKey) act(() => finish?.());
    const again = await screen.findByRole("button", { name: "Ещё раз" });
    expect(recorder).toBe(original);
    if (ctrlKey) {
      press("Escape");
      fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
      await screen.findByRole("heading", { name: title, level: 1 });
    } else {
      fireEvent.click(again);
      await waitFor(() => expect(view.state.doc.toString()).toContain(order));
    }
  }
});

test("a kind without text keeps the sound, closes the strip and lets Done finish", async () => {
  const user = userEvent.setup();
  await open({ model: false });
  say();
  await editor();
  await screen.findByText("Диктуйте");
  const original = recorder;
  await user.click(screen.getByRole("button", { name: "Все поля" }));
  await user.click(await screen.findByRole("button", { name: "Вид: Заметка. Сменить" }));
  await user.click(await screen.findByRole("button", { name: "Показание датчика" }));
  await screen.findByText("Без текста: запись из одних свойств.", { selector: ".undo-failed span" });
  expect(document.querySelector(".voice")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await screen.findByText("Сохранено");
  expect(document.querySelector(".editor")).toBeNull();
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  await screen.findByRole("button", { name: "Все поля" });
  expect(screen.queryByRole("button", { name: "Ещё раз" })).toBeNull();
  fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
  await editor("Исходник записи");
  await screen.findByRole("button", { name: "Ещё раз" });
  expect(recorder).toBe(original);
  press("Escape");
});

test("from a form field the caret visibly moves to the end of the body before dictation", async () => {
  await open();
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  const view = await editor();
  act(() => view.dispatch({ selection: { anchor: 0 } }));
  act(() => screen.getByRole("textbox", { name: "Название" }).focus());
  say();
  expect(view.state.selection.main.head).toBe(text.length);
  expect(view.contentDOM).toHaveFocus();
  await screen.findByText("Диктуйте");
  press("Enter");
  await waitFor(() => expect(view.state.doc.toString()).toBe(text + " " + order));
});

test.each(["before", "after"])("a source draft found %s the key never receives an order", async (when) => {
  const draft = {
    ...fromPayload(payload(text + " Завтра."), undefined, "atom"),
    revision: 1,
    session: touch(undefined, { by: "", crystal: MAIN_CRYSTAL, base: null }, "held"),
  };
  const source = sourceOf(draft, "ru");
  const inSource = { ...draft, session: { ...draft.session, source } };
  saveDraft(key, when === "before" ? inSource : draft);
  const release = delayForms();
  try {
    await open();
    say();
    if (when === "before") await screen.findByText("Диктуйте");
    else {
      await screen.findByText("Что изменить?");
      act(() => recorder.stop());
      await screen.findByText(order);
      act(() => saveDraft(key, inSource));
    }
    release();
    const field = await editor("Исходник записи");
    if (when === "before") press("Escape");
    else await screen.findByText("Запись изменилась");
    expect(document.querySelector(".voice")).toBeNull();
    expect(field.state.doc.toString()).toBe(source);
    expect(loadDraft(key)?.session?.source).toBe(source);
    expect(asked).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

test("source accepts dictation alone, even when it replaces the field during recording", async () => {
  await open();
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  await editor();
  say();
  await screen.findByText("Диктуйте");
  fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
  const source = await editor("Исходник записи");
  const before = source.state.doc.toString();
  act(() => source.dispatch({ selection: { anchor: before.length } }));
  expect(screen.queryByRole("button", { name: "Изменить" })).toBeNull();
  press("Enter");
  await waitFor(() => expect(loadDraft(key)?.session?.source).toContain(order));
  undo(source);
  expect(source.state.doc.toString()).toBe(before);
  say();
  await screen.findByText("Диктуйте");
  expect(press("Tab")).toBe(true);
  press("Escape");
  expect(asked).not.toHaveBeenCalled();
});

test("an order survives replacement of the field only with the same title and text", async () => {
  await open();
  const toggle = () => fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  toggle();
  const first = { view: await editor(), apply: vi.fn() };
  const page = { current: document.querySelector<HTMLElement>(".rec__page") };
  const writing = { page, writing: true, view: { revision: 1 } } as Writing;
  const source = inEditor(writing, first);
  toggle();
  await waitFor(() => expect(first.view.dom.isConnected).toBe(false));
  toggle();
  const next = { view: await editor(), apply: vi.fn() };
  expect(current(writing, next, source, "ru")).toBe(true);
  expect(current(writing, next, { ...source, title: "Было" }, "ru")).toBe(false);
  expect(current(writing, next, { ...source, text: "Было" }, "ru")).toBe(false);
});

test.each(["Escape", "Stop", "leave"])("%s aborts a pending order, even if the answer comes", async (how) => {
  const { seen, unmount } = await open();
  const cancelled = vi.fn();
  const { gate, release } = pause();
  const started = vi.fn();
  server.use(
    http.post(spoken, async ({ request }) => {
      request.signal.addEventListener("abort", cancelled);
      started();
      await gate;
      return HttpResponse.json(answer);
    }),
  );
  say();
  await screen.findByText("Что изменить?");
  const timers = vi.spyOn(globalThis, "setTimeout");
  try {
    press("Enter");
    await screen.findByText("Правит…");
    await waitFor(() => expect(started).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Стоп" })).toBeNull();
    if (how === "Stop") {
      const slow = timers.mock.calls.find(([, ms]) => ms === 10_000)?.[0];
      if (typeof slow !== "function") throw new Error("Missing timer");
      act(() => slow());
      fireEvent.click(screen.getByRole("button", { name: "Стоп" }));
    } else if (how === "leave") unmount();
    else press("Escape");
    await waitFor(() => expect(cancelled).toHaveBeenCalled());
  } finally {
    timers.mockRestore();
    release();
  }
  await act(async () => {});
  expect(document.querySelector(".voice-preview")).toBeNull();
  expect(seen.sent).toEqual([]);
});

test("the menu starts listening, an unclear order can be repeated and Esc discards it", async () => {
  const { seen } = await open();
  server.use(
    http.post(spoken, async ({ request }) => {
      asked(await request.json());
      return HttpResponse.json({ edits: [], numbers: [], negations: [] });
    }),
  );
  const selection = select();
  await userEvent.click(screen.getByRole("button", { name: "Ещё" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Сказать правку" }));
  await screen.findByText("Что изменить?");
  press("Enter");
  await screen.findByText("Не понял, что изменить");
  expect(asked).toHaveBeenCalledWith(expect.objectContaining({ selection }));
  press("Enter");
  await screen.findByText("Что изменить?");
  press("Escape");
  expect(document.querySelector(".voice")).toBeNull();
  expect(seen.sent).toEqual([]);
});

test.each([
  ["spoken_too_long", "Текст длиннее 12 000 знаков."],
  ["unknown_refusal", "Не получилось"],
])("the strip explains a refusal with known words only: %s", async (code, message) => {
  await open();
  server.use(http.post(spoken, () => problem(422, code, { detail: "internal" })));
  say();
  await screen.findByText("Что изменить?");
  press("Enter");
  await screen.findByText(message);
});

test.each(["Enter", "button after a break"])("the recorder leaves the order for %s", async (how) => {
  await open();
  say();
  await screen.findByText("Что изменить?");
  const original = recorder;
  act(() => {
    if (how !== "Enter") recorder.onerror?.();
    recorder.stop();
  });
  await screen.findByText(order);
  if (how === "Enter") expect(screen.queryByText(broken)).toBeNull();
  else expect(screen.getByText(broken)).toBeInTheDocument();
  expect(screen.queryByText("Ещё раз")).toBeNull();
  expect(asked).not.toHaveBeenCalled();
  if (how === "Enter") press("Enter");
  else fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
  await screen.findByText("12 → 14");
  expect(recorder).toBe(original);
  expect(asked).toHaveBeenCalledWith(expect.objectContaining({ order }));
});

test("Done leaves a broken recording open with its words and a warning", async () => {
  const { seen } = await open({ model: false });
  say();
  const view = await editor();
  await screen.findByText("Диктуйте");
  recorder.onerror?.();
  await userEvent.click(screen.getByRole("button", { name: "Готово" }));
  await screen.findByText(broken);
  expect(view.dom.isConnected).toBe(true);
  expect(loadDraft(key)?.body).toBe(text + " " + order);
  flushAll();
  expect(seen.sent).toEqual([]);
});

test("the recorder stopping leaves its words in the draft", async () => {
  await open({ model: false });
  say();
  const view = await editor();
  await screen.findByText("Диктуйте");
  act(() => recorder.stop());
  await waitFor(() => expect(view.state.doc.toString()).toBe(text + " " + order));
  expect(loadDraft(key)?.body).toBe(text + " " + order);
  expect(asked).not.toHaveBeenCalled();
});

test("disabled speech offers its settings without opening the editor", async () => {
  resetSpeech("empty");
  await open();
  expect(say()).toBe(false);
  await screen.findByText("Диктовка выключена");
  expect(screen.getByRole("button", { name: "Включить" })).toBeInTheDocument();
  expect(document.querySelector(".editor")).toBeNull();
});

test("an old version keeps Ctrl+R without starting speech", async () => {
  versionsMock.state = "newer";
  await renderWithApp(<Page of={VERSIONED} at={R.lab3} />, `/atom/${VERSIONED}?view=versions&at=${R.lab3}`);
  await waitFor(() => expect(document.querySelector(".rec__col > .vline")).not.toBeNull());
  await waitFor(() => expect(say()).toBe(false));
  expect(document.querySelector(".voice")).toBeNull();
});

test("access ends before the form loads: retry the sound with all the stored fields", async () => {
  connectTeam();
  const release = delayForms();
  try {
    const fields = { tags: ["поход"], about: ["atm:0193b7c2-5e1a-7d40-9f2e-000000000005"] };
    const { client, seen } = await open({ crystal: cloud, model: false, fields });
    say();
    await screen.findByText("Диктуйте");
    const original = recorder;
    press("Enter");
    // The microphone is idle and cannot start again while the recognised words wait for the field.
    expect(await screen.findByRole("button", { name: "Сказать" })).toBeDisabled();
    connectTeam({ role: "reader" });
    await act(() => client.invalidateQueries({ queryKey: q.crystals().queryKey }));
    await screen.findByText("Эту запись нельзя править.");
    expect(loadDraft(key)).toBeNull();
    release();
    connectTeam();
    await act(() => client.invalidateQueries({ queryKey: q.crystals().queryKey }));
    await editor();
    fireEvent.click(await screen.findByRole("button", { name: "Ещё раз" }));
    await waitFor(() => expect(loadDraft(key)?.body).toContain(order));
    expect(loadDraft(key)?.values).toMatchObject(fields);
    expect(recorder).toBe(original);
    expect(seen.sent).toEqual([]);
  } finally {
    release();
  }
});

test("losing access closes the strip with a reason and keeps the dictated draft", async () => {
  connectTeam();
  const { client, seen } = await open({ crystal: cloud, model: false });
  say();
  await editor();
  await screen.findByText("Диктуйте");
  press("Enter");
  await waitFor(() => expect(loadDraft(key)?.body).toContain(order));
  say();
  await screen.findByText("Диктуйте");
  connectTeam({ role: "reader" });
  await act(() => client.invalidateQueries({ queryKey: q.crystals().queryKey }));
  await screen.findByText("Эту запись нельзя править.");
  expect(document.querySelector(".voice")).toBeNull();
  expect(loadDraft(key)?.body).toBe(text + " " + order);
  expect(seen.sent).toEqual([]);
  // The right to write may come back under the window of the settings.
  const form = document.querySelector(".editor__fields")?.parentElement;
  form?.setAttribute("inert", "");
  connectTeam();
  await act(() => client.invalidateQueries({ queryKey: q.crystals().queryKey }));
  await screen.findByRole("button", { name: "Ещё раз" });
  press("Escape");
});

test("the right goes while words wait: they lie in a text of their own, and nothing is typed", async () => {
  connectTeam();
  const { client, seen } = await open({ crystal: cloud, model: false });
  fireEvent.keyDown(window, { code: "KeyE", ctrlKey: true });
  const view = await editor();
  const typed = `${text} Завтра.`;
  act(() => view.dispatch({ changes: { from: text.length, insert: " Завтра." }, userEvent: "input.type" }));
  say();
  await screen.findByText("Диктуйте");
  expect(document.querySelector('.voice button[aria-label="Закрыть"]')).not.toBeNull();
  // a save holds the field
  view.dom.closest(".editor__fields")?.setAttribute("inert", "");
  press("Enter");
  expect(await screen.findByRole("button", { name: "Сказать" })).toBeDisabled();
  connectTeam({ role: "reader" });
  await act(() => client.invalidateQueries({ queryKey: q.crystals().queryKey }));
  await screen.findByText("Эту запись нельзя править.");
  expect(view.state.doc.toString()).toBe(typed);
  expect(loadDraft(key)?.body).toBe(typed);
  expect(keysOf(ASIDE).map((at) => loadDraft(at)?.body)).toEqual([`${text} ${order}`]);
  expect(seen.sent).toEqual([]);
});

test("a local reader keeps Ctrl+R, a server page leaves it and offers no menu row", async () => {
  connectTeam({ role: "reader" });
  const app = await open({ crystal: cloud });
  await screen.findByText("только чтение");
  expect(say()).toBe(false);
  await screen.findByText("Эту запись нельзя править.");
  app.unmount();
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, role: "member", owner: false })),
  );
  await open();
  expect(say()).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Ещё" }));
  await screen.findByRole("menuitem", { name: "Сведения" });
  expect(screen.queryByRole("menuitem", { name: "Сказать правку" })).toBeNull();
});
