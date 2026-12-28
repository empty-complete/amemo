// «Черновики» (FINAL 22): each row says its state, one press goes on with the text, and no deed of the list loses a
// letter or writes over one.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { Library } from "../../app/shell/Library";
import { problem } from "../../mocks/documents";
import views from "../../mocks/fixtures/records-b.json";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { continueFromList, DraftsOrHome, draftRow } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { N1, typedService } from "../../test/typedService";
import { takeOwn } from "../record/arrival";
import type { Kept as Joining } from "../versions/kept";
import { draftKey, holdKey, JOINING, loadDraft, ownDraftKey, saveDraft, saveText } from "../write/drafts";
import { type Draft, emptyDraft } from "../write/proposal";
import { newQuickDraft, type QuickDraft, readQuickDrafts, storeQuickDraft } from "../write/quickDrafts";
import { asideOf, type Session, touch } from "../write/session";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { captureScope } from "./drafts";
import { goOn } from "./waiting";

const scope = captureScope(session);
const accepted = {
  changeset_id: "fixture",
  complete: true,
  records: [{ ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000ff" }],
  queued: [],
  report: {},
};
const HELD_ID = "0123456789abcdef0123456789abcdef";
const heldFile = `held/${HELD_ID}.0a1b2c3d.json`;

function draft(text: string, extra: Partial<QuickDraft> = {}) {
  const d = { ...newQuickDraft(null, "ru"), text, homeScope: scope, ...extra };
  storeQuickDraft(d);
  return d;
}

/** The device answers with one held thought of this vault. */
function held() {
  const thought = {
    v: 1,
    id: HELD_ID,
    text: "Мачта после ветра\nвторая строка",
    slot: "ru",
    about: null,
    updated: "2026-12-10T08:00:00Z",
    file: heldFile,
    state: "conflict",
    held: { reason: "conflict" },
  };
  server.use(http.get("*/api/v1/drafts", () => HttpResponse.json({ drafts: [thought] })));
}

/** A text typed over a stored record; without a session it is one of 0.1.0a19. */
function text(label: string, session?: Partial<Session>, kept?: Draft["kept"]): Draft {
  const begun = touch(undefined, { by: "", crystal: null, base: null });
  const own = session && { ...begun, ...session };
  return { ...emptyDraft("note"), label, body: "Хомуты затянуты.", revision: 1, session: own, kept };
}
const over = (id: string) => draftKey("edit", `atm:${id}`);
/** A joining that was begun over a record. */
const join = (id: string, more: Partial<Joining> = {}) => {
  const choices = { p1: { take: "text", text: "Трос «ё» заменён.", mine: "Трос цел.", other: "Троса нет." } };
  const begun = { at: 1, heads: { mine: "m1", other: "o1" }, choices, ...more };
  saveText(`${JOINING}atm:${id}`, JSON.stringify(begun));
};

const open = () =>
  renderWithApp(
    <>
      <DraftsOrHome />
      <UndoToasts />
    </>,
    "/drafts",
  );
/** What stands before the name of a row: the words, and the sentences under its mark. */
async function state(title: string) {
  const lead = (await draftRow(title)).querySelector(".rowgrid__lead");
  const why = lead?.querySelector(".infotip__text")?.textContent;
  const words = lead?.querySelector(".why__words") ?? lead;
  return [words?.textContent, ...(why ? [why.replace("\n", " ")] : [])];
}
const says = (title: string, words: string[]) =>
  waitFor(async () => expect(await state(title)).toEqual(words));
const HALF = ["Не закончено"];
const HERE = ["Только на этом устройстве"];
const GONE = ["Убран", "Лежит здесь 7 дней."];
const SILENT = ["Не записалось", "amemo не отвечает. Ваш текст не пропал."];

async function menu(title: string) {
  const press = async () =>
    userEvent.click(within(await draftRow(title)).getByRole("button", { name: "Ещё" }));
  await press();
  // the menu before gives the focus back a moment after it is gone, and on a slow runner that shuts this one
  const shown = await screen.findByRole("menu", {}, { timeout: 1000 }).catch(() => null);
  if (!shown) await press();
  return within(await screen.findByRole("menu"));
}
const rowsOf = () => screen.getAllByRole("menuitem").map((x) => x.textContent);
/** A deed under «⋯» of the row. */
const choose = async (title: string, name: string) =>
  userEvent.click((await menu(title)).getByRole("menuitem", { name }));
/** The button of the toast. */
const answer = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

/** All that lies in this browser of typed texts, by their places. */
const lies = () =>
  Object.fromEntries(
    Object.keys(localStorage)
      .filter((key) => /^amemo\.(draft|aside|capture|joining)/.test(key))
      .map((key) => [key, JSON.parse(localStorage.getItem(key) ?? "", (k, v) => (k === "at" ? 0 : v))]),
  );

afterEach(() => {
  resetQueue();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  takeOwn("");
});

test("the library shows «Черновики» while anything lies there, and counts what is not put away", async () => {
  await renderWithApp(<Library />);
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: /^Все записи/ });
  expect(within(library).queryByRole("link", { name: /^Черновики/ })).toBeNull();
  const d = draft("Проверить датчик В-2");
  const entry = await within(library).findByRole("link", { name: "Черновики 1" });
  expect(entry).toHaveAttribute("href", "/drafts");
  // directly below «Все записи»
  expect(within(library).getByRole("link", { name: /^Все записи/ }).nextElementSibling).toBe(entry);
  act(() => void storeQuickDraft({ ...d, away: { at: Date.now() } }));
  expect(await within(library).findByRole("link", { name: "Черновики" })).toBeVisible();
});

test("the draft being typed in the home field does not count", async () => {
  const typed = draft("Пишу прямо сейчас");
  sessionStorage.setItem(`amemo.home:${scope}`, typed.id);
  await renderWithApp(<Library />);
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: /^Все записи/ });
  expect(within(library).queryByRole("link", { name: /^Черновики/ })).toBeNull();
});

test("each thought says its state before the name; what was put away comes last", async () => {
  held();
  draft("Убранная", { away: { at: Date.now() } });
  draft("Сравнить с психрометром\nв 8:00");
  draft("Нет ответа", { delivery: "unconfirmed" });
  draft("Не принято", { refused: true });
  draft("Скрыто <private>секрет</private>");
  draft("Ждёт связи", { delivery: "queued" });
  draft("Чужой кристалл", { homeScope: JSON.stringify(["другая", "person:other"]) });
  await open();
  const heading = await screen.findByRole("heading", { name: "Черновики", level: 1 });
  expect(await state("Сравнить с психрометром")).toEqual(HALF);
  expect(await state("Нет ответа")).toEqual(SILENT);
  expect(await state("Мачта после ветра")).toEqual(["Не записалось", "Такая запись уже есть."]);
  expect(await state("Не принято")).toEqual(["Не записалось", "amemo не принимает этот текст."]);
  expect(await state("Скрыто")).toEqual(HERE);
  expect(await state("Убранная")).toEqual(GONE);
  // on their way by themselves, or of another vault
  expect(screen.queryByText("Ждёт связи")).toBeNull();
  expect(screen.queryByText("Чужой кристалл")).toBeNull();
  const page = heading.closest(".drafts") as HTMLElement;
  expect([...page.querySelectorAll(".rowgrid__title")].at(-1)).toHaveTextContent("Убранная");
  // yellow is only what did not go through, and no row calls itself saved
  expect(page.querySelectorAll(".why[data-warn]")).toHaveLength(3);
  expect(page).not.toHaveTextContent(/сохран/i);
  expect(heading.parentElement).toHaveTextContent(/^Черновики$/);
  expect(within(page).queryByRole("checkbox")).toBeNull();
});

test("each text of a record says its state; others' texts and those typed now are not there", async () => {
  connectTeam({ state: "revoked" });
  const LOST = "Ваш текст не пропал.";
  saveDraft(over("r1"), text("Отказано", { state: "refused", why: "нет названия" }));
  saveDraft(over("r2"), text("Оставлено", { state: "held" }));
  saveDraft(over("r3"), text("Из прежней версии"));
  saveDraft(asideOf(over("r4"), "s1"), text("Отменённое", {}, { as: "undone", at: Date.now() }));
  saveDraft(asideOf(over("r4"), "s2"), text("С личными словами", {}, { as: "private", at: Date.now() }));
  saveDraft(over("r5"), text("Без ответа", { state: "ended", silent: { times: 1, at: 1 } }));
  saveDraft(over("r6"), text("Без сервера", { state: "ended", silent: { times: 1, at: 1, away: true } }));
  saveDraft(over("r7"), text("Доступ закрыт", { state: "held", crystal: TEAM }));
  saveDraft(over("r8"), text("Записи нет", { state: "held", crystal: TEAM, gone: true }));
  saveDraft(draftKey("new", null), text("Ещё не запись", { state: "held" }));
  // the record has it, another person typed it, and one is typed right now
  saveDraft(over("s1"), text("Записано", { state: "written" }));
  saveDraft(over("s2"), text("Чужое", { state: "held", by: "another" }));
  saveDraft(over("s3"), text("Пишется сейчас", {}));
  const free = holdKey(over("s3"));
  await open();
  await says("Отказано", ["Не записалось", "Нет названия."]);
  const begun = ["Оставлено", "Из прежней версии", "Отменённое", "Ещё не запись"];
  for (const title of begun) await says(title, HALF);
  await says("С личными словами", HERE);
  await says("Без ответа", SILENT);
  await says("Без сервера", HERE);
  await says("Доступ закрыт", ["Не записалось", `Доступ к «${TEAM_NAME}» закрыт. ${LOST}`]);
  await says("Записи нет", ["Не записалось", `Этой записи в «${TEAM_NAME}» больше нет. ${LOST}`]);
  for (const title of ["Записано", "Чужое", "Пишется сейчас"]) expect(screen.queryByText(title)).toBeNull();
  act(free);
  await says("Пишется сейчас", HALF);
});

test("another has changed the record meanwhile: the mark names who", async () => {
  connectTeam();
  const person = { uid: "0193b7c2-0000-7000-8000-00000000b0b0", name: "Борис" };
  const credit = { writer: "person:boris", person };
  const first = views[N1].payload;
  typedService({ credit, crystal: { id: TEAM, name: TEAM_NAME } }, [first, first]);
  saveDraft(draftKey("edit", N1), text("Правка", { state: "apart", crystal: TEAM }));
  await open();
  await says("Правка", ["Не записалось", "Есть правка: Борис."]);
});

/** A copy on the device of a text that was being typed. */
const typed = (id: string, text: string, updated: string, state = "typing") => ({
  v: 1,
  id,
  text,
  slot: "ru",
  about: null,
  updated,
  file: `${id}.json`,
  state,
});
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

test("the words a crash took from the browser come back from the device", async () => {
  const behind = { ...newQuickDraft(null, "ru"), text: "Мачта ст", homeScope: scope, updated: ago(61) };
  localStorage.setItem(`amemo.capture:${behind.id}`, JSON.stringify(behind));
  const drafts = [
    typed("1".repeat(32), "Последние слова перед сбоем", ago(60)),
    typed(behind.id, "Мачта стоит ровно", ago(60)),
    // a saved thought is on its way to the base, and the last one is being typed in another window
    typed("2".repeat(32), "Сохранённая мысль", ago(60), "pending"),
    typed("3".repeat(32), "Пишется сейчас", ago(0)),
  ];
  server.use(http.get("*/api/v1/drafts", () => HttpResponse.json({ drafts })));
  await open();
  await says("Последние слова перед сбоем", HALF);
  expect(document.querySelectorAll(".rowgrid__row")).toHaveLength(2);
  await userEvent.click(within(await draftRow("Мачта стоит ровно")).getByText("Мачта стоит ровно"));
  expect(await screen.findByRole("textbox", { name: "Записать мысль" })).toHaveValue("Мачта стоит ровно");
  expect(readQuickDrafts()).toMatchObject([{ id: behind.id, text: "Мачта стоит ровно", homeScope: scope }]);
});

test("a thought put away takes along the copy the device got after the list was read", async () => {
  const d = draft("Убрать совсем");
  const updated = ago(0);
  let reads = 0;
  let there = true;
  server.use(
    http.get("*/api/v1/drafts", () => {
      reads += 1;
      return HttpResponse.json({ drafts: there && reads > 1 ? [typed(d.id, d.text, updated)] : [] });
    }),
    http.delete("*/api/v1/drafts/:id", ({ request, params }) => {
      there = !(params.id === d.id && new URL(request.url).searchParams.get("updated") === updated);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await open();
  await choose("Убрать совсем", "Убрать");
  // the device would send it otherwise
  await waitFor(() => expect(there).toBe(false));
  await says("Убрать совсем", GONE);
});

test("a draft of an earlier session emptied at once takes along its copy on the device", async () => {
  const updated = ago(60);
  const dropped: unknown[] = [];
  server.use(
    http.get("*/api/v1/drafts", () =>
      HttpResponse.json({ drafts: dropped.length ? [] : [typed("4".repeat(32), "Вчерашнее", updated)] }),
    ),
    http.delete("*/api/v1/drafts/:id", ({ request, params }) => {
      dropped.push([params.id, new URL(request.url).searchParams.get("updated")]);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { field } = await continueFromList("Вчерашнее");
  await userEvent.clear(field);
  await waitFor(() => expect(dropped).toEqual([["4".repeat(32), updated]]));
});

test("a press on the row opens the draft in the home capture field", async () => {
  draft("Обсудить обогрев корпуса");
  const { field } = await continueFromList("Обсудить обогрев корпуса");
  expect(field).toHaveValue("Обсудить обогрев корпуса");
});

test("a press on a held thought opens it as a new draft that recovers it", async () => {
  held();
  const { field } = await continueFromList("Мачта после ветра");
  expect(field).toHaveValue("Мачта после ветра\nвторая строка");
  expect(readQuickDrafts()).toMatchObject([{ text: "Мачта после ветра\nвторая строка", recover: heldFile }]);
});

test("a press goes on where the text was begun: what is not finished opens in writing", async () => {
  saveDraft(over("r1"), text("Оставлено", { state: "held" }));
  saveDraft(over("r2"), text("Отказано", { state: "refused", why: "нет названия" }));
  const aside = asideOf(over("r4"), "s1");
  saveDraft(aside, text("Отменённое", {}, { as: "undone", at: Date.now() }));
  const { router } = await open();
  const press = async (title: string, id: string) => {
    await userEvent.click(within(await draftRow(title)).getByText(title));
    const at = () => decodeURIComponent(router.state.location.pathname);
    await waitFor(() => expect(at()).toBe(`/atom/atm:${id}`));
    const opens = takeOwn(`atm:${id}`);
    await act(() => router.navigate({ to: "/drafts" }));
    return opens;
  };
  expect(await press("Оставлено", "r1")).toBe("text");
  expect(loadDraft(over("r1"))).toMatchObject({ label: "Оставлено", session: { state: "typing" } });
  // it stands there as it is, with its reason
  expect(await press("Отказано", "r2")).toBeNull();
  expect(loadDraft(over("r2"))?.session?.state).toBe("refused");
  // put aside, it lies over its record again
  expect(await press("Отменённое", "r4")).toBe("text");
  expect(loadDraft(aside)).toBeNull();
  expect(loadDraft(over("r4"))).toMatchObject({ label: "Отменённое", session: { state: "typing" } });
  expect(loadDraft(over("r4"))?.kept).toBeUndefined();
});

test("a begun joining is a row of its record, and opens as it was left", async () => {
  const user = userEvent.setup();
  join("r1", { title: "Стык" });
  // one of what is typed with what was saved since is the row of that text
  saveDraft(over("r2"), text("Правка", { state: "held", base: { id: "m1", n: 1 } }));
  join("r2", { title: "Правка", way: "draft" });
  // written: nobody goes on with it
  join("r3", { title: "Записано", over: true });
  const { router } = await open();
  await says("Стык", HALF);
  await says("Правка", HALF);
  expect(document.querySelectorAll(".rowgrid__row")).toHaveLength(2);
  await choose("Стык", "Скопировать текст");
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("Трос «ё» заменён."));
  await user.click(within(await draftRow("Стык")).getByText("Стык"));
  const search = { view: "versions", step: "merge", at: "o1" };
  await waitFor(() => expect(router.state.location.search).toMatchObject(search));
  await act(() => router.navigate({ to: "/drafts" }));
  await user.click(within(await draftRow("Правка")).getByText("Правка"));
  await waitFor(() => expect(router.state.location.pathname).not.toBe("/drafts"));
  expect(takeOwn("atm:r2")).toBe("join");
});

test.each<[string, () => unknown, string[]]>([
  ["begun", () => draft("Мачта"), ["Скопировать текст", "Убрать"]],
  [
    "a thought that did not go through",
    () => draft("Мачта", { delivery: "unconfirmed" }),
    ["Записать ещё раз", "Скопировать текст", "Убрать"],
  ],
  [
    "a text of a record that did not",
    () => saveDraft(over("r1"), text("Мачта", { state: "refused" })),
    ["Скопировать текст", "Убрать"],
  ],
  ["put away", () => draft("Мачта", { away: { at: 1 } }), ["Вернуть", "Скопировать текст", "Удалить"]],
])("«⋯» has the few deeds of the row: %s", async (_name, lay, deeds) => {
  lay();
  await open();
  await menu("Мачта");
  expect(rowsOf()).toEqual(deeds);
});

test("the menu opens by the right button, Shift+F10, and a press on a row that was put away", async () => {
  const user = userEvent.setup();
  draft("Проверить крепление");
  draft("Убранная", { away: { at: Date.now() } });
  await open();
  const opener = async (title: string) =>
    (await draftRow(title)).querySelector(".rowgrid__open") as HTMLElement;
  const shut = async () => {
    // the menu takes the focus a frame later
    await waitFor(() => expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  };
  await user.pointer({ target: await opener("Проверить крепление"), keys: "[MouseRight]" });
  expect(await screen.findByRole("menuitem", { name: "Убрать" })).toBeVisible();
  await shut();
  (await opener("Проверить крепление")).focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(await screen.findByRole("menuitem", { name: "Убрать" })).toBeVisible();
  await shut();
  fireEvent.click(await opener("Убранная"));
  expect(await screen.findByRole("menuitem", { name: "Вернуть" })).toBeVisible();
  expect(readQuickDrafts()).toHaveLength(2);
});

const WORDS = "Вернуться к «ё»-мачте";
const LAY: Record<string, () => unknown> = {
  "a thought": () => draft(`${WORDS}\nвторая строка`, { delivery: "unconfirmed" }),
  "a text left over a record": () => saveDraft(over("r1"), text(WORDS, { state: "held" })),
  "a refused one": () => saveDraft(over("r1"), text(WORDS, { state: "refused", why: "нет названия" })),
  "one of 0.1.0a19": () => saveDraft(over("r1"), text(WORDS)),
  "a new record": () => saveDraft(draftKey("new", "atm:r9"), text(WORDS, { state: "held" })),
  "one that lay aside": () => saveDraft(asideOf(over("r1"), "s1"), text(WORDS, {}, { as: "undone", at: 1 })),
  "a joining": () => join("r1", { title: WORDS }),
};
test.each(Object.keys(LAY))("«Убрать» and «Вернуть» keep every letter: %s", async (kind) => {
  LAY[kind]?.();
  const before = lies();
  await open();
  const was = await state(WORDS);
  await choose(WORDS, "Убрать");
  await says(WORDS, GONE);
  await answer("Вернуть"); // of «Убрано»
  expect(await screen.findByText("Черновик вернулся")).toBeVisible();
  await says(WORDS, was as string[]);
  expect(lies()).toEqual(before);
  await choose(WORDS, "Убрать");
  await says(WORDS, GONE);
  await choose(WORDS, "Вернуть");
  await says(WORDS, was as string[]);
  expect(lies()).toEqual(before);
});

test("a thought the device keeps is put away and comes back too", async () => {
  held();
  await open();
  const title = "Мачта после ветра";
  await choose(title, "Убрать");
  await says(title, GONE);
  expect(readQuickDrafts()).toMatchObject([{ text: `${title}\nвторая строка`, recover: heldFile }]);
  await choose(title, "Вернуть");
  await says(title, ["Не записалось", "Такая запись уже есть."]);
  expect(readQuickDrafts()).toEqual([]);
});

test("«Вернуть» writes over nothing: a text typed there since takes the grey row", async () => {
  const aside = asideOf(over("r4"), "s1");
  saveDraft(aside, text("Прежний «ё»", { state: "held" }, { as: "removed", at: Date.now() }));
  saveDraft(over("r4"), text("Новый «ё»", { state: "held" }));
  await open();
  await choose("Прежний «ё»", "Вернуть");
  await says("Прежний «ё»", HALF);
  await says("Новый «ё»", GONE);
  expect(loadDraft(over("r4"))?.label).toBe("Прежний «ё»");
  // one that is typed right now is not touched at all: the other waits beside it
  let free = () => {};
  act(() => {
    free = holdKey(over("r4"));
  });
  await choose("Новый «ё»", "Вернуть");
  await says("Новый «ё»", HALF);
  expect(loadDraft(over("r4"))?.label).toBe("Прежний «ё»");
  act(free);
  await says("Прежний «ё»", HALF);
});

test("two new texts of one place: the one that comes back goes on beside the other", async () => {
  const place = draftKey("new", "atm:r9");
  const laid = asideOf(place, "s1");
  saveDraft(laid, text("Прежний «ё»", { state: "held" }, { as: "removed", at: Date.now() }));
  saveDraft(place, text("Новый «ё»", { state: "held" }));
  const { router } = await open();
  await choose("Прежний «ё»", "Вернуть");
  await says("Прежний «ё»", HALF);
  await says("Новый «ё»", HALF);
  expect(loadDraft(laid)).toBeNull();
  expect(loadDraft(place)?.label).toBe("Новый «ё»");
  await userEvent.click(within(await draftRow("Прежний «ё»")).getByText("Прежний «ё»"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
  // the page of the place it was begun at, with this very text
  const { draft: id, ...from } = router.state.location.search as { draft?: string };
  expect(from).toEqual({ related: "atm:r9" });
  expect(loadDraft(ownDraftKey(id ?? ""))).toMatchObject({ label: "Прежний «ё»", body: "Хомуты затянуты." });
});

test("«Удалить» asks nothing, «Отменить» gives the text back, and then it is gone", async () => {
  const titles = ["Мачта «ё»", "Убранное"];
  draft("Мачта «ё»", { away: { at: Date.now() } });
  saveDraft(asideOf(over("r4"), "s1"), text("Убранное", {}, { as: "removed", at: Date.now() }));
  const before = lies();
  await open();
  for (const title of titles) {
    await choose(title, "Удалить");
    expect(await screen.findByText("Удалено")).toBeVisible();
    expect(screen.queryByText(title)).toBeNull();
    await answer("Отменить");
    await says(title, GONE);
  }
  expect(lies()).toEqual(before);
  for (const title of titles) {
    await choose(title, "Удалить");
    // the focus goes on to what is left: a menu opened before that would close again
    await waitFor(() => expect(document.querySelector(".rowgrid__open:focus, h1:focus")).not.toBeNull());
  }
  expect(await screen.findByText("Черновиков нет")).toBeVisible();
  expect(loadDraft(asideOf(over("r4"), "s1"))).toBeNull();
});

test("after a deed the focus stays on the row that came into its place", async () => {
  saveDraft(over("r1"), text("Текст r1", { state: "held", at: 1 }));
  saveDraft(over("r2"), text("Текст r2", { state: "held", at: 2 }));
  await open();
  await choose("Текст r2", "Убрать"); // the first of the two: the newest
  await says("Текст r2", GONE);
  const opener = (await draftRow("Текст r1")).querySelector(".rowgrid__open");
  await waitFor(() => expect(opener).toHaveFocus());
});

test("«Записать ещё раз» writes the same thought; after the last one the list is empty", async () => {
  type Sent = { proposals: { payload: { body: Record<string, string>; tags?: string[] } }[] };
  const sent: Sent[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as Sent);
      return HttpResponse.json(accepted);
    }),
  );
  draft("Ставим мачту на 2 м #мачта", { delivery: "unconfirmed" });
  await open();
  await choose("Ставим мачту на 2 м #мачта", "Записать ещё раз");
  expect(await screen.findByText("Черновиков нет")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.proposals[0]?.payload.body).toEqual({ ru: "Ставим мачту на 2 м #мачта" });
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["мачта"]);
  expect(readQuickDrafts()).toEqual([]);
});

test("refused once more, a thought keeps its letters and says what the check said", async () => {
  server.use(http.post("*/api/v1/submit", () => problem(422, "check_rejected")));
  const d = draft("Нужен ли обогрев В-2 зимой?", { refused: true });
  await open();
  await choose(d.text, "Записать ещё раз");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не записалось");
  await says(d.text, ["Не записалось", "Отклонено проверкой."]);
  expect(readQuickDrafts()).toMatchObject([{ id: d.id, text: d.text, refused: true }]);
  expect(readQuickDrafts()[0]?.delivery).toBeUndefined();
});

test("a thought of the device sent again without an answer stays one row", async () => {
  held();
  server.use(http.post("*/api/v1/submit", () => problem(503, "unavailable")));
  await open();
  await choose("Мачта после ветра", "Записать ещё раз");
  await says("Мачта после ветра", SILENT);
  expect(readQuickDrafts()).toMatchObject([{ recover: heldFile, delivery: "unconfirmed" }]);
  expect(document.querySelectorAll(".rowgrid__row")).toHaveLength(1);
});

/** The own amemo keeps the text of a shared record that was not written. */
function room() {
  const seen = { deleted: [] as string[], refuses: false };
  const row = { ref: "atm:r1", crystal: null, label: { ru: "Мачта вместе" }, at: "2026-12-20T08:00:00Z" };
  const payload = { kind: "note", label: { ru: "Мачта вместе" }, body: { ru: "Наш «ё» текст" } };
  const base = { id: "rev5", n: 5 };
  const copy = { ref: "atm:r1", room: "R", key: "K", state: "", slot: "ru", base, payload };
  server.use(
    http.get("*/api/v1/live/drafts", () => HttpResponse.json({ drafts: seen.deleted.length ? [] : [row] })),
    http.get("*/api/v1/live/drafts/:ref", () => HttpResponse.json(copy)),
    http.delete("*/api/v1/live/drafts/:ref", ({ params }) => {
      if (seen.refuses) return problem(503, "unavailable");
      seen.deleted.push(String(params.ref));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return seen;
}

test("a shared text the own amemo keeps goes aside whole, and only once it lies here", async () => {
  const seen = room();
  seen.refuses = true;
  await open();
  await says("Мачта вместе", HALF);
  await choose("Мачта вместе", "Убрать");
  await screen.findByRole("alert");
  // it could not be taken away there: it is where it was, and once
  expect(await state("Мачта вместе")).toEqual(HALF);
  expect(lies()).toEqual({});
  seen.refuses = false;
  await choose("Мачта вместе", "Убрать");
  await says("Мачта вместе", GONE);
  expect(seen.deleted).toEqual(["atm:r1"]);
  await choose("Мачта вместе", "Вернуть");
  await says("Мачта вместе", HALF);
  const session = { state: "held", room: { id: "R" }, base: { id: "rev5", n: 5 } };
  expect(loadDraft(over("r1"))).toMatchObject({ body: "Наш «ё» текст", revision: 5, session });
});

test("a text left in the room of a shared one is one row, and goes with the copy of its room", async () => {
  const seen = room();
  saveDraft(over("r1"), text("Мачта вместе", { state: "held", room: { id: "R" } }));
  await open();
  await says("Мачта вместе", HALF);
  expect(screen.getAllByText("Мачта вместе", { selector: ".rowgrid__title" })).toHaveLength(1);
  await choose("Мачта вместе", "Убрать");
  await says("Мачта вместе", GONE);
  expect(seen.deleted).toEqual(["atm:r1"]);
  expect(loadDraft(over("r1"))).toBeNull();
});

const beside = draftKey("new", "atm:r9");

test.each<[string, string, Partial<Draft>, object]>([
  ["a plain one", "none", {}, {}],
  ["«В запись»", "quote:1a2b", {}, { draft: "1a2b" }],
  ["an answer", "atm:r9", { links: { answers: ["atm:r9"] } }, { answers: "atm:r9" }],
  ["about the page", "atm:r9", { values: { about: ["atm:r9"] } }, { about: "atm:r9" }],
  ["beside a record", "atm:r9", { values: { about: ["atm:r1"] } }, { related: "atm:r9" }],
  // each with a draft of its own: the place stands in the text, not in the key
  ["own, plain", "quote:1a2b", { beside: draftKey("new", null) }, { draft: "1a2b" }],
  [
    "own, an answer",
    "quote:1a2b",
    { beside, links: { answers: ["atm:r9"] } },
    { draft: "1a2b", answers: "atm:r9" },
  ],
  [
    "own, about the page",
    "quote:1a2b",
    { beside, values: { about: ["atm:r9"] } },
    { draft: "1a2b", about: "atm:r9" },
  ],
  ["own, beside a record", "quote:1a2b", { beside }, { draft: "1a2b", related: "atm:r9" }],
])("a press on a new thought opens the page it was begun on: %s", (_name, place, more, search) => {
  const key = draftKey("new", place);
  saveDraft(key, { ...text("Новая мысль"), ...more });
  expect(goOn({ key })).toEqual({ search });
});
