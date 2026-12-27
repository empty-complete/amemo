import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { Library } from "../../app/shell/Library";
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

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test("the library shows «Черновики» under «Все записи» only while there is a draft", async () => {
  const view = await renderWithApp(<Library />);
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: "Все записи" });
  expect(within(library).queryByRole("link", { name: /^Черновики \d/ })).toBeNull();
  draft("Проверить датчик В-2");
  const entry = await within(library).findByRole("link", { name: "Черновики 1" });
  expect(entry).toHaveAttribute("href", "/drafts");
  // directly below «Все записи»
  expect(within(library).getByRole("link", { name: "Все записи" }).nextElementSibling).toBe(entry);
  view.unmount();
});

test("the draft being typed in the home field does not count", async () => {
  const typed = draft("Пишу прямо сейчас");
  sessionStorage.setItem(`amemo.home:${scope}`, typed.id);
  await renderWithApp(<Library />);
  const library = await screen.findByRole("region", { name: "Библиотека" });
  await within(library).findByRole("link", { name: "Все записи" });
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
  expect(within(first).getByRole("button", { name: "Продолжить" })).toBeVisible();
  expect(within(first).getByRole("button", { name: "Запомнить" })).toBeVisible();
  expect(within(first).getByRole("button", { name: "Удалить" })).toBeVisible();
  expect(
    within(await draftRow("Нет ответа")).getByText("Сохранение не подтверждено: служба не ответила"),
  ).toBeVisible();
  const hidden = await draftRow("Скрыто");
  expect(within(hidden).getByText("Есть скрытый текст: хранится только в этом браузере")).toBeVisible();
  expect(within(hidden).queryByRole("button", { name: "Запомнить" })).toBeNull();
  expect(
    within(await draftRow("Мачта после ветра")).getByText("Не сохранено: ключ занят другой записью"),
  ).toBeVisible();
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
  const lost = await draftRow("Последние слова перед сбоем");
  expect(within(lost).getByRole("button", { name: "Запомнить" })).toBeVisible();
  expect(screen.getByText("2 черновика")).toBeVisible();
  await userEvent.click(
    within(await draftRow("Мачта стоит ровно")).getByRole("button", { name: "Продолжить" }),
  );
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
  await userEvent.click(within(await draftRow("Удалить совсем")).getByRole("button", { name: "Удалить" }));
  await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Удалить" }));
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

test("continue opens the draft in the home capture field", async () => {
  draft("Обсудить обогрев корпуса");
  const { field } = await continueFromList("Обсудить обогрев корпуса");
  expect(field).toHaveValue("Обсудить обогрев корпуса");
});

test("continue on a held thought opens it as a new draft that recovers it", async () => {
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
  await userEvent.click(
    within(await draftRow("Ставим мачту на 2 м #мачта")).getByRole("button", { name: "Запомнить" }),
  );
  await screen.findByText("Мысль сохранена.");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.proposals[0]?.payload.body).toEqual({ ru: "Ставим мачту на 2 м #мачта" });
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["мачта"]);
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
  expect(readQuickDrafts()).toEqual([]);
  await waitFor(() => expect(within(library).queryByRole("link", { name: /^Черновики \d/ })).toBeNull());
});

test("a refused send keeps the draft as it was and says why", async () => {
  server.use(
    http.post("*/api/v1/submit", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Unprocessable", status: 422, detail: "Запись отклонена службой" },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const d = draft("Нужен ли обогрев В-2 зимой?");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  await userEvent.click(
    within(await draftRow("Нужен ли обогрев В-2 зимой?")).getByRole("button", { name: "Запомнить" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/отклонена/);
  expect(readQuickDrafts()).toMatchObject([{ id: d.id, text: d.text }]);
  expect(readQuickDrafts()[0]?.delivery).toBeUndefined();
});

test("delete asks once, then the draft and its held thought go", async () => {
  const deleted = held();
  draft("Вернуться к мачте");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  await userEvent.click(within(await draftRow("Вернуться к мачте")).getByRole("button", { name: "Удалить" }));
  const ask = await screen.findByRole("dialog");
  expect(within(ask).getByRole("heading")).toHaveTextContent("Удалить черновик «Вернуться к мачте»?");
  await userEvent.click(within(ask).getByRole("button", { name: "Отмена" }));
  expect(readQuickDrafts()).toHaveLength(1);
  await userEvent.click(within(await draftRow("Вернуться к мачте")).getByRole("button", { name: "Удалить" }));
  await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(readQuickDrafts()).toEqual([]));
  expect(screen.queryByText("Вернуться к мачте")).toBeNull();
  await userEvent.click(within(await draftRow("Мачта после ветра")).getByRole("button", { name: "Удалить" }));
  await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Удалить" }));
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

test("every action is reachable from the keyboard and named", async () => {
  draft("Клавиатура");
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const row = await draftRow("Клавиатура");
  within(row).getByRole("checkbox").focus();
  await userEvent.tab();
  expect(within(row).getByRole("button", { name: "Продолжить" })).toHaveFocus();
  await userEvent.tab();
  expect(within(row).getByRole("button", { name: "Запомнить" })).toHaveFocus();
  await userEvent.tab();
  expect(within(row).getByRole("button", { name: "Удалить" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByRole("dialog")).toBeVisible();
});

test("the empty list says so", async () => {
  await renderWithApp(<DraftsOrHome />, "/drafts");
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
});

test("an unsaved shared text is in the list: it opens on its record and is deleted from the own amemo", async () => {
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
  expect(within(row).getByText("Общий текст не записан")).toBeVisible();
  expect(within(row).queryByRole("button", { name: "Запомнить" })).toBeNull();
  await userEvent.click(within(row).getByRole("button", { name: "Удалить" }));
  await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(deleted).toEqual(["atm:r1"]));
  await waitFor(() => expect(screen.queryByText("Мачта вместе")).toBeNull());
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
  const free = holdKey(over("r7"));
  await renderWithApp(<DraftsOrHome />, "/drafts");
  const why = async (label: string, words: string) =>
    expect(within(await draftRow(label)).getByText(words)).toBeVisible();
  await why("Отказано", "Не сохранилось: нет названия");
  await why("Для всех", "Видно только вам");
  await why("Из прежней версии", "Не сохранено");
  await why("Отменённое", "Отменено");
  expect(screen.getByText("4 черновика")).toBeVisible();
  act(free);
  await why("Пишется сейчас", "Не сохранено");
});

test("a text put aside lies over its record again with the pencil; it can be copied and deleted", async () => {
  const user = userEvent.setup();
  const aside = asideOf(over("r4"), "s1");
  saveDraft(aside, text("Убранное", {}, { as: "removed", at: Date.now() }));
  const { router } = await renderWithApp(<DraftsOrHome />, "/drafts");
  const press = async (name: string) =>
    user.click(within(await draftRow("Убранное")).getByRole("button", { name }));
  await press("Скопировать");
  const words = "# Убранное\n\nХомуты затянуты.";
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(words));
  await press("Продолжить");
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:r4"));
  expect(loadDraft(aside)).toBeNull();
  expect(loadDraft(over("r4"))).toMatchObject({ label: "Убранное", session: { state: "typing" } });
  expect(loadDraft(over("r4"))?.kept).toBeUndefined();
  await act(() => router.navigate({ to: "/drafts" }));
  await press("Удалить");
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(loadDraft(over("r4"))).toBeNull());
  expect(await screen.findByText("Черновиков нет.")).toBeVisible();
});

test.each<[string, string, Partial<Draft>, object]>([
  ["a plain one", "none", {}, {}],
  ["«В запись»", "quote:1a2b", {}, { draft: "1a2b" }],
  ["an answer", "atm:r9", { links: { answers: ["atm:r9"] } }, { answers: "atm:r9" }],
  ["about the page", "atm:r9", { values: { about: ["atm:r9"] } }, { about: "atm:r9" }],
  ["beside a record", "atm:r9", { values: { about: ["atm:r1"] } }, { related: "atm:r9" }],
])("the pencil of a new thought opens the page it was begun on: %s", (_name, place, more, search) => {
  const key = draftKey("new", place);
  saveDraft(key, { ...text("Новая мысль"), ...more });
  expect(goOn({ key, title: "", at: null, says: "" })).toEqual({ search });
});
