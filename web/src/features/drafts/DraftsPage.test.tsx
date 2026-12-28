import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { Library } from "../../app/shell/Library";
import { db } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { continueFromList, DraftsOrHome, draftRow } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { draftKey, holdKey, loadDraft, saveDraft } from "../write/drafts";
import { type Draft, emptyDraft } from "../write/proposal";
import { newQuickDraft, type QuickDraft, readQuickDrafts, storeQuickDraft } from "../write/quickDrafts";
import { asideOf, type Session, touch } from "../write/session";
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
  const deleted: string[] = [];
  server.use(
    http.get("*/api/v1/drafts", () =>
      HttpResponse.json({
        drafts: deleted.length
          ? []
          : [
              {
                v: 1,
                id: HELD_ID,
                text: "Мачта после ветра\nвторая строка",
                slot: "ru",
                about: null,
                updated: "2026-12-10T08:00:00Z",
                file: heldFile,
                state: "conflict",
                held: { reason: "conflict" },
              },
            ],
      }),
    ),
    http.delete("*/api/v1/drafts/:id", ({ request }) => {
      deleted.push(new URL(request.url).searchParams.get("file") ?? "");
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return deleted;
}

async function menu(text: string) {
  await userEvent.click(within(await draftRow(text)).getByRole("button", { name: "Ещё" }));
  return within(await screen.findByRole("menu"));
}

/** «Удалить» stands under ⋯ of the row and opens the question. */
async function askDelete(text: string) {
  const actions = await menu(text);
  await userEvent.click(actions.getByRole("menuitem", { name: "Удалить" }));
  return within(await screen.findByRole("dialog", { name: /^Удалить/ }));
}
const deleteDraft = async (text: string) =>
  userEvent.click((await askDelete(text)).getByRole("button", { name: "Удалить" }));

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

test("the library shows «Черновики» under «Все записи» only while there is a draft", async () => {
  const view = await renderWithApp(<Library />);
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: /^Все записи/ });
  expect(within(library).queryByRole("link", { name: /^Черновики \d/ })).toBeNull();
  draft("Проверить датчик В-2");
  const entry = await within(library).findByRole("link", { name: "Черновики 1" });
  expect(entry).toHaveAttribute("href", "/drafts");
  // directly below «Все записи»
  expect(within(library).getByRole("link", { name: /^Все записи/ }).nextElementSibling).toBe(entry);
  view.unmount();
});

test("the draft being typed in the home field does not count", async () => {
  const typed = draft("Пишу прямо сейчас");
  sessionStorage.setItem(`amemo.home:${scope}`, typed.id);
  await renderWithApp(<Library />);
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: /^Все записи/ });
  expect(within(library).queryByRole("link", { name: /^Черновики \d/ })).toBeNull();
});

test("the list shows the first line, the time and the reason; another vault's drafts stay out", async () => {
  held();
  draft("Сравнить с психрометром\nв 8:00");
  draft("Нет ответа", { delivery: "unconfirmed" });
  draft("Скрыто <private>секрет</private>");
  draft("Чужой кристалл", { homeScope: JSON.stringify(["другая", "person:other"]) });
  await renderWithApp(<DraftsOrHome />, "/drafts");
  expect(await screen.findByRole("heading", { name: "Черновики", level: 1 })).toBeVisible();
  const first = await draftRow("Сравнить с психрометром");
  expect(first.querySelector("time")).not.toBeNull();
  // Only the menu trigger stands beside the title.
  const deeds = (row: HTMLElement) =>
    within(row)
      .getAllByRole("button")
      .slice(1)
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
  expect(deeds(first)).toEqual(["Ещё"]);
  // A failure is in the title cell even where the optional columns are hidden.
  const lost = await draftRow("Нет ответа");
  expect(lost.querySelector(".rowgrid__need")).toHaveTextContent("Не сохранено: служба не ответила");
  expect(within(lost).getByText("Не сохранено")).toHaveClass("drafts__failed");
  // the row shows the state alone, its reason is under the mark
  expect(within(lost).getByText("Служба не ответила")).toHaveClass("infotip__text");
  expect(deeds(lost)).toEqual(["Ещё"]);
  const taken = await draftRow("Мачта после ветра");
  expect(taken).toHaveTextContent("Не сохранено: такая запись уже есть");
  const hidden = await draftRow("Скрыто");
  expect(within(hidden).getByText("Только на этом устройстве")).not.toHaveClass("drafts__failed");
  expect(deeds(hidden)).toEqual(["Ещё"]);
  expect(screen.queryByText("Чужой кристалл")).toBeNull();
  expect(screen.getByText("4 черновика")).toBeVisible();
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
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const lost = await menu("Последние слова перед сбоем");
  expect(lost.getByRole("menuitem", { name: "Запомнить" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(screen.getByText("2 черновика")).toBeVisible();
  await userEvent.click(within(await draftRow("Мачта стоит ровно")).getByText("Мачта стоит ровно"));
  expect(await screen.findByRole("textbox", { name: "Записать мысль" })).toHaveValue("Мачта стоит ровно");
  expect(readQuickDrafts()).toMatchObject([{ id: behind.id, text: "Мачта стоит ровно", homeScope: scope }]);
});

test("a deleted draft takes along the copy the device got after the list was read", async () => {
  const d = draft("Удалить совсем");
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
  await renderWithApp(<DraftsOrHome />, "/drafts");
  await deleteDraft("Удалить совсем");
  await waitFor(() => expect(there).toBe(false));
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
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

test("remember sends the draft; after the last one the list is empty and the entry goes", async () => {
  const sent: { proposals: { payload: { body: Record<string, string>; tags?: string[] } }[] }[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as (typeof sent)[number]);
      return HttpResponse.json(accepted);
    }),
  );
  draft("Ставим мачту на 2 м #мачта");
  await renderWithApp(
    <>
      <Library />
      <DraftsOrHome />
    </>,
    "/drafts",
  );
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: "Черновики 1" });
  const actions = await menu("Ставим мачту на 2 м #мачта");
  await userEvent.click(actions.getByRole("menuitem", { name: "Запомнить" }));
  await screen.findByText("Мысль сохранена.");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.proposals[0]?.payload.body).toEqual({ ru: "Ставим мачту на 2 м #мачта" });
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["мачта"]);
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
  expect(readQuickDrafts()).toEqual([]);
  await waitFor(() => expect(within(library).queryByRole("link", { name: /^Черновики \d/ })).toBeNull());
});

test("a refused send keeps the draft as it was and says why", async () => {
  server.use(http.post("*/api/v1/submit", () => problem(422, "check_rejected")));
  const d = draft("Нужен ли обогрев В-2 зимой?");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const actions = await menu("Нужен ли обогрев В-2 зимой?");
  await userEvent.click(actions.getByRole("menuitem", { name: "Запомнить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Отклонено проверкой.");
  expect(readQuickDrafts()).toMatchObject([{ id: d.id, text: d.text }]);
  expect(readQuickDrafts()[0]?.delivery).toBeUndefined();
});

test("delete asks once, then the draft and its held thought go", async () => {
  const deleted = held();
  draft("Вернуться к мачте");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const ask = await askDelete("Вернуться к мачте");
  expect(ask.getByRole("heading")).toHaveTextContent("Удалить черновик «Вернуться к мачте»?");
  await userEvent.click(ask.getByRole("button", { name: "Отмена" }));
  expect(readQuickDrafts()).toHaveLength(1);
  await deleteDraft("Вернуться к мачте");
  await waitFor(() => expect(readQuickDrafts()).toEqual([]));
  expect(screen.queryByText("Вернуться к мачте")).toBeNull();
  await deleteDraft("Мачта после ветра");
  await waitFor(() => expect(deleted).toEqual([heldFile]));
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
});

test("several drafts are selected and deleted at once", async () => {
  draft("Первый");
  draft("Второй");
  draft("Третий");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  await userEvent.click(await screen.findByRole("checkbox", { name: "Выбрать «Первый»" }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Выбрать «Второй»" }));
  const bar = screen.getByRole("toolbar", { name: "Выбранные черновики" });
  expect(within(bar).getByText("Выбрано 2")).toBeVisible();
  await userEvent.click(within(bar).getByRole("button", { name: "Удалить" }));
  const ask = await screen.findByRole("dialog");
  expect(within(ask).getByRole("heading")).toHaveTextContent("Удалить 2 черновика?");
  await userEvent.click(within(ask).getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(readQuickDrafts().map((d) => d.text)).toEqual(["Третий"]));
  expect(screen.queryByRole("toolbar")).toBeNull();
});

test("right click and Shift+F10 open the draft menu without submitting it", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  server.use(
    http.post("*/api/v1/submit", () => {
      submit();
      return HttpResponse.json(accepted);
    }),
  );
  draft("Проверить крепление");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const row = await draftRow("Проверить крепление");
  const opener = within(row).getByRole("button", { name: /^Проверить крепление/ });
  await user.pointer({ target: opener, keys: "[MouseRight]" });
  expect(await screen.findByRole("menuitem", { name: "Удалить" })).toBeVisible();
  // the menu takes the focus a frame later
  await waitFor(() => expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  opener.focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(await screen.findByRole("menuitem", { name: "Удалить" })).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  expect(readQuickDrafts()).toHaveLength(1);
});

test("the keyboard menu offers Remember first and Delete second", async () => {
  draft("Клавиатура");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const row = await draftRow("Клавиатура");
  const opener = within(row).getByRole("button", { name: /^Клавиатура/ });
  fireEvent.keyDown(opener, { key: "ContextMenu" });
  const items = await screen.findAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual(["Запомнить", "Удалить"]);
});

test("a refused draft offers Save again first while queued thoughts stay out of the list", async () => {
  server.use(http.post("*/api/v1/submit", () => HttpResponse.json(accepted)));
  const queued = draft("Ждёт связи", { delivery: "queued" });
  draft("Не принято", { refused: true });
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const row = await draftRow("Не принято");
  expect(row.querySelector(".rowgrid__need")).toHaveTextContent("Не сохранено: служба отклонила запись");
  expect(screen.queryByText("Ждёт связи")).toBeNull();
  const actions = await menu("Не принято");
  const retry = actions.getByRole("menuitem", { name: "Сохранить ещё раз" });
  expect(actions.getAllByRole("menuitem")[0]).toBe(retry);
  await userEvent.click(retry);
  await waitFor(() => expect(readQuickDrafts().map((d) => d.id)).toEqual([queued.id]));
});

test("a long press selects, then Remember saves in order and keeps refusals selected", async () => {
  const user = userEvent.setup();
  const sent: string[] = [];
  let release = () => {};
  const firstReply = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: [{ payload: { body: { ru: string } } }] };
      const text = proposals[0].payload.body.ru;
      sent.push(text);
      if (sent.length === 1) await firstReply;
      return text === "Спорный" ? problem(409, "version_conflict") : HttpResponse.json(accepted);
    }),
  );
  draft("Первый");
  draft("Спорный");
  draft("Третий");
  draft("Только здесь <private>скрыто</private>");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const first = within(await draftRow("Первый")).getByText("Первый");
  await user.pointer({ target: first, keys: "[TouchA>]" });
  const bar = within(await screen.findByRole("toolbar", { name: "Выбранные черновики" }));
  await user.pointer("[/TouchA]");
  expect(sent).toEqual([]);
  for (const title of ["Спорный", "Третий", "Только здесь"]) await user.click(await screen.findByText(title));
  const order = screen.getAllByText(/^(Первый|Спорный|Третий)$/).map((el) => el.textContent);
  expect(bar.getByText("Выбрано 4")).toBeVisible();
  await user.click(bar.getByRole("button", { name: "Запомнить" }));
  try {
    await waitFor(() => expect(sent).toEqual(order.slice(0, 1)));
    expect(bar.getByRole("button", { name: "Запомнить" })).toBeDisabled();
    expect(bar.getByRole("button", { name: "Удалить" })).toBeDisabled();
  } finally {
    release();
  }
  expect(await screen.findByText("Сохранено: 2")).toBeVisible();
  expect(sent).toEqual(order);
  const refused = await draftRow("Спорный");
  expect(within(refused).getByRole("checkbox")).toBeChecked();
  expect(within(refused).getByRole("alert")).toHaveTextContent("Изменилось. Откройте снова.");
  expect(bar.getByText("Выбрано 2")).toBeVisible();
  await user.click(within(refused).getByRole("checkbox"));
  expect(bar.queryByRole("button", { name: "Запомнить" })).toBeNull();
  expect(bar.getByRole("button", { name: "Удалить" })).toBeVisible();
});

test("an unconfirmed retry of a held thought keeps its tick and reason on the local copy", async () => {
  held();
  server.use(http.post("*/api/v1/submit", () => problem(503, "unavailable")));
  await renderWithApp(<DraftsOrHome />, "/drafts");
  await userEvent.click(within(await draftRow("Мачта после ветра")).getByRole("checkbox"));
  await userEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await screen.findByText("Сохранено: 0");
  const row = await draftRow("Мачта после ветра");
  expect(within(row).getByRole("checkbox")).toBeChecked();
  expect(within(row).getByRole("alert")).toBeVisible();
  expect(readQuickDrafts()).toMatchObject([{ recover: heldFile, delivery: "unconfirmed" }]);
});

test("the crystal the drafts go to is named once, and only when there are two", async () => {
  draft("Первый");
  draft("Второй");
  const one = await renderWithApp(<DraftsOrHome />, "/drafts");
  await draftRow("Второй");
  expect(screen.queryByText("Куда пойдёт")).toBeNull();
  one.unmount();
  const created_at = "2026-12-01T10:00:00Z";
  const work = "0193b7c2-0000-7000-8000-00000000c001";
  db.crystals.push({ id: work, name: "Работа", main: false, created_at });
  saveDraft(over("r1"), text("Правка", { state: "held", crystal: work }));
  await renderWithApp(<DraftsOrHome />, "/drafts");
  expect(await screen.findByText("Куда пойдёт")).toHaveTextContent("Основной");
  expect(screen.getAllByText("Основной")).toHaveLength(1);
  // a text of a record goes where its record is
  expect(within(await draftRow("Правка")).getByText("Работа")).toBeVisible();
});

test("the empty list says so", async () => {
  await renderWithApp(<DraftsOrHome />, "/drafts");
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
});

test("an unsaved shared text opens on its record and is deleted from the own amemo", async () => {
  const deleted: string[] = [];
  server.use(
    http.get("*/api/v1/live/drafts", () =>
      HttpResponse.json({
        drafts: deleted.length
          ? []
          : [{ ref: "atm:r1", crystal: "c1", label: { ru: "Мачта вместе" }, at: "2026-12-20T08:00:00Z" }],
      }),
    ),
    http.delete("*/api/v1/live/drafts/:ref", ({ params }) => {
      deleted.push(String(params.ref));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const row = await draftRow("Мачта вместе");
  expect(row).toHaveTextContent("Не сохранено: общий текст");
  await userEvent.click(within(row).getByRole("checkbox"));
  const bar = screen.getByRole("toolbar", { name: "Выбранные черновики" });
  expect(within(bar).queryByRole("button", { name: "Запомнить" })).toBeNull();
  await userEvent.click(within(row).getByRole("checkbox"));
  await deleteDraft("Мачта вместе");
  await waitFor(() => expect(deleted).toEqual(["atm:r1"]));
  await waitFor(() => expect(screen.queryByText("Мачта вместе")).toBeNull());
});

test("a text left in the room of a shared one is one row, and goes with the copy of its room", async () => {
  const deleted: string[] = [];
  const row = { ref: "atm:r1", crystal: "c1", label: { ru: "Мачта вместе" }, at: "2026-12-20T08:00:00Z" };
  server.use(
    http.get("*/api/v1/live/drafts", () => HttpResponse.json({ drafts: deleted.length ? [] : [row] })),
    http.delete("*/api/v1/live/drafts/:ref", ({ params }) => {
      deleted.push(String(params.ref));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  saveDraft(over("r1"), text("Мачта вместе", { state: "held", room: { id: "R" } }));
  await renderWithApp(<DraftsOrHome />, "/drafts");
  expect(await draftRow("Мачта вместе")).toHaveTextContent("Правки видны только вам");
  expect(screen.queryByText("Не сохранено: общий текст")).toBeNull();
  await deleteDraft("Мачта вместе");
  await waitFor(() => expect(deleted).toEqual(["atm:r1"]));
  expect(loadDraft(over("r1"))).toBeNull();
});

/** A text typed over a stored record; without a session it is one of 0.1.0a19. */
function text(label: string, session?: Partial<Session>, kept?: Draft["kept"]): Draft {
  const begun = touch(undefined, { by: "", crystal: null, base: null });
  const own = session && { ...begun, ...session };
  return { ...emptyDraft("note"), label, body: "Хомуты затянуты.", revision: 1, session: own, kept };
}
const over = (id: string) => draftKey("edit", `atm:${id}`);

test("the texts of records that wait are in the list, each with its reason", async () => {
  saveDraft(over("r1"), text("Отказано", { state: "refused", why: "нет названия" }));
  saveDraft(over("r2"), text("Для всех", { state: "held" }));
  saveDraft(over("r3"), text("Из прежней версии"));
  saveDraft(asideOf(over("r4"), "s1"), text("Отменённое", {}, { as: "undone", at: Date.now() }));
  // the record has it, another person typed it, and one is typed right now
  saveDraft(over("r5"), text("Записано", { state: "written" }));
  saveDraft(over("r6"), text("Чужое", { state: "held", by: "another" }));
  saveDraft(over("r7"), text("Пишется сейчас", {}));
  saveDraft(draftKey("new", null), text("Ещё не запись", { state: "held" }));
  const free = holdKey(over("r7"));
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const why = async (label: string, words: string) => expect(await draftRow(label)).toHaveTextContent(words);
  await why("Отказано", "Не сохранилось: нет названия");
  await why("Для всех", "Правки видны только вам");
  await why("Ещё не запись", "Видно только вам");
  await why("Из прежней версии", "Не сохранено");
  await why("Отменённое", "Отменено");
  // only what failed has the warning colour
  const failed = [...document.querySelectorAll(".drafts__failed")].map((x) => x.textContent);
  expect(failed.sort()).toEqual(["Не сохранено", "Не сохранилось"]);
  expect(screen.getByText("5 черновиков")).toBeVisible();
  act(free);
  await why("Пишется сейчас", "Не сохранено");
});

test("a press on a text put aside lays it over its record again; ⋯ copies and deletes it", async () => {
  const user = userEvent.setup();
  const aside = asideOf(over("r4"), "s1");
  saveDraft(aside, text("Убранное", {}, { as: "removed", at: Date.now() }));
  const { router } = await renderWithApp(<DraftsOrHome />, "/drafts");
  // the row itself opens it: no button beside ⋯
  const row = await draftRow("Убранное");
  expect(within(row).getAllByRole("button")).toHaveLength(2);
  const [copy, ...rest] = (await menu("Убранное")).getAllByRole("menuitem");
  expect(copy).toHaveTextContent("Скопировать");
  expect(rest.map((x) => x.textContent)).toEqual(["Удалить"]);
  await user.click(copy as HTMLElement);
  const words = "# Убранное\n\nХомуты затянуты.";
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(words));
  await user.click(within(await draftRow("Убранное")).getByText("Убранное"));
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:r4"));
  expect(loadDraft(aside)).toBeNull();
  expect(loadDraft(over("r4"))).toMatchObject({ label: "Убранное", session: { state: "typing" } });
  expect(loadDraft(over("r4"))?.kept).toBeUndefined();
  await act(() => router.navigate({ to: "/drafts" }));
  await deleteDraft("Убранное");
  await waitFor(() => expect(loadDraft(over("r4"))).toBeNull());
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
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
  expect(goOn({ key, title: "", at: null, says: "" })).toEqual({ search });
});
