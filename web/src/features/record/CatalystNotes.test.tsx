// What Catalyst did at the words of a note and what he asks: one line and one question under the title of the record.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import views from "../../mocks/fixtures/records-b.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { ANSWERED, notesMock } from "../../mocks/notes";
import { sampleTalk } from "../../mocks/talk";
import { renderWithApp } from "../../test/render";
import { enqueue, resetQueue, UNDO_MS } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { CatalystLine } from "./CatalystLine";
import "./CatalystNotes"; // its texts
import { RecordPage } from "./RecordPage";

type S = components["schemas"];
const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const OTHER = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const id = (n: number) => `0194b1d0-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;
const ref = (n: number) => `atm:${id(n)}`;
const PACKAGE = id(50);

const WHO: S["NoteMark"] = {
  id: id(1),
  kind: "who",
  state: "open",
  word: "Тимура",
  name: "Тимур",
  options: [],
};
const WHICH: S["NoteMark"] = {
  id: id(2),
  kind: "which",
  state: "open",
  word: "Анна",
  name: "Анна",
  options: [
    { ref: ref(11), label: "Анна Белова" },
    { ref: ref(12), label: "Анна Ким", hint: "Стройка" },
    { ref: ref(13), label: "Анна Волкова" },
  ],
};
const LINK: S["NoteMark"] = {
  id: id(3),
  kind: "link",
  state: "open",
  word: "свяжи с расчётом опор",
  name: "расчёт опор",
  options: [{ ref: ref(21), label: "Нагрузка на опоры" }],
};
const ANNA: S["NoteAct"] = { do: "person", ref: ref(11), label: "Анна Белова", sure: true };
const did = (...acts: S["NoteAct"][]): S["NoteLine"] => ({
  changeset: PACKAGE,
  at: "2026-12-27T09:00:00Z",
  acts,
  left: [],
});

afterEach(async () => {
  resetQueue();
  vi.useRealTimers();
  await act(() => i18n.changeLanguage("ru"));
});

async function open(noted: Parameters<typeof notesMock.put>[1]) {
  notesMock.put(N1, noted);
  const user = userEvent.setup(vi.isFakeTimers() ? { advanceTimers: vi.advanceTimersByTime } : {});
  await renderWithApp(
    <>
      <RecordPage recordRef={N1} />
      <UndoToasts />
    </>,
    `/atom/${N1}`,
  );
  await screen.findByRole("heading", { level: 1 });
  return user;
}
const press = async (user: ReturnType<typeof userEvent.setup>, name: string, role = "button") =>
  user.click(await screen.findByRole(role, { name }));
/** «Вернуть» brings this back and leaves those records as they are now. */
const revert = (noted: Parameters<typeof notesMock.put>[1], kept: string[] = [], wait?: Promise<void>) =>
  server.use(
    http.post("/api/v1/changesets/:id/revert", async ({ params }) => {
      notesMock.sent.push([`/changesets/${params.id}/revert`, {}]);
      await wait;
      notesMock.put(N1, noted);
      return HttpResponse.json({
        changeset_id: id(60),
        reverted: params.id,
        retired: [],
        restored: [],
        declined: [],
        skipped: kept.map((ref) => ({ ref, why: "changed_later" })),
        links: 0,
      });
    }),
  );

test.each([
  [
    "ru",
    "Каталист: связал с «Канатная дорога» и ещё 1, теги #расчёт, #опоры, человек: Анна Белова (не уверен) и ещё 5",
    "Каталист: связал с «Канатная дорога», «Опоры», теги #расчёт, #опоры, человек: Анна Белова (не уверен), " +
      "вид «решение», папка «Расчёты», кристалл «Работа», название, дата 12 ноября",
    " Вернуть Перепроверить",
  ],
  [
    "en",
    "Catalyst: linked to “Канатная дорога” and 1 more, tags #расчёт, #опоры, person: Анна Белова (not sure) and 5 more",
    "Catalyst: linked to “Канатная дорога”, “Опоры”, tags #расчёт, #опоры, person: Анна Белова (not sure), " +
      "kind “решение”, folder “Расчёты”, crystal “Работа”, title, dated November 12",
    " Undo Check again",
  ],
])("the line says all he did in one order, three pieces first: %s", async (lang, short, whole, end) => {
  const acts: S["NoteAct"][] = [
    { do: "date", label: `${new Date().getFullYear()}-11-12` },
    { do: "title", label: "Запас" },
    { do: "crystal", label: "Работа" },
    { do: "folder", label: "Расчёты" },
    { do: "kind", label: "решение" },
    { ...ANNA, sure: false },
    { do: "tag", label: "расчёт" },
    { do: "tag", label: "опоры" },
    { do: "link", ref: ref(31), label: "Канатная дорога" },
    { do: "link", ref: ref(32), label: "Опоры" },
  ];
  const nothing = () => {};
  await act(() => i18n.changeLanguage(lang));
  await renderWithApp(
    <CatalystLine acts={acts} onUndo={nothing} onAgain={nothing} onOther={nothing} onNobody={nothing} />,
  );
  const line = document.querySelector(".catline");
  expect(line?.textContent).toBe(short + end);
  expect(line?.querySelectorAll(".catline__acts .smallbtn")).toHaveLength(2);
  expect(line?.querySelectorAll(".morebtn > svg.turns")).toHaveLength(2);
  await userEvent.click(screen.getByRole("button", { name: /5/ }));
  expect(line?.textContent).toBe(whole + end);
  expect(line).toHaveFocus();
});

test("«Вернуть» takes all of it back, and what was changed since is named", async () => {
  const user = await open({ catalyst: did(ANNA) });
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  revert({ catalyst: undefined }, [OTHER], wait);
  const undo = await screen.findByRole("button", { name: "Вернуть" });
  await user.click(undo);
  expect(undo).toHaveAttribute("aria-busy", "true");
  await user.click(undo);
  release();
  const kept = views[OTHER].payload.label.ru;
  expect(await screen.findByText(`Как было. Изменено позже: «${kept}»`)).toBeInTheDocument();
  await waitFor(() => expect(document.querySelector(".catline")).toBeNull());
  expect(notesMock.sent).toEqual([[`/changesets/${PACKAGE}/revert`, {}]]);
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});

test("one press answers for all records, can be taken back for a moment, then the next question comes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  notesMock.reaches = 4;
  const user = await open({ marks: [WHO, WHICH] });
  expect(await screen.findByText("Тимур — кто это?")).toBeInTheDocument();
  expect(screen.queryByText("Анна — кто именно?")).toBeNull(); // one at a time
  await press(user, "Новый человек");
  const back = await screen.findByRole("button", { name: "Вернуть" });
  await waitFor(() => expect(back).toHaveFocus());
  expect(back).toHaveClass("smallbtn");
  expect(back).toHaveAccessibleDescription("Тимур — новый человек, в 4 записях");
  revert({ marks: [WHO, WHICH] });
  await user.click(back);
  expect(await screen.findByText("Как было")).toBeInTheDocument();
  await press(user, "Не человек");
  expect(await screen.findByText("Тимур — не человек, в 4 записях")).toBeInTheDocument();
  expect(screen.queryByText("Анна — кто именно?")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  expect(await screen.findByText("Анна — кто именно?")).toBeInTheDocument();
  expect(notesMock.sent).toEqual([
    [`/marks/${WHO.id}/answer`, { answer: "new" }],
    [`/changesets/${ANSWERED}/revert`, {}],
    [`/marks/${WHO.id}/answer`, { answer: "not_person" }],
  ]);
});

test("a new person who is there already is taken, and the answer says who it is", async () => {
  server.use(
    http.post("/api/v1/marks/:id/answer", () =>
      HttpResponse.json({ changeset: ANSWERED, records: 1, to: { ref: ref(13), label: "Тимур Ким" } }),
    ),
  );
  const user = await open({ marks: [WHO] });
  await press(user, "Новый человек");
  expect(await screen.findByText("Тимур — это Тимур Ким")).toBeInTheDocument();
});

test("four buttons at most; another one is found by the typed name, or made", async () => {
  server.use(
    http.get("/api/v1/suggest", ({ request }) => {
      expect(new URL(request.url).searchParams.get("kind")).toBe("person");
      return HttpResponse.json([
        { ref: ref(13), target: "atom", kind_or_class: "person", label: "Анна Волкова" },
      ]);
    }),
  );
  const user = await open({ marks: [WHICH] });
  const question = await screen.findByRole("region", { name: "Анна — кто именно?" });
  const buttons = within(question).getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual([
    "Анна Белова",
    "Анна КимСтройка",
    "Другой…",
    "Не человек",
  ]);
  await press(user, "Другой…");
  const field = await screen.findByRole("combobox", { name: "Найти человека" });
  expect(field).toHaveValue("Анна");
  await user.type(field, " Лис");
  await press(user, "Новый человек «Анна Лис»", "option");
  expect(await screen.findByText("Анна Лис — новый человек")).toBeInTheDocument();
  expect(notesMock.sent).toEqual([[`/marks/${WHICH.id}/answer`, { answer: "new", name: "Анна Лис" }]]);
});

test("a link is answered with a record, or with nothing", async () => {
  const user = await open({ marks: [LINK] });
  expect(await screen.findByText("С чем связать: «расчёт опор»?")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Ни с чем" })).toBeInTheDocument();
  await press(user, "Нагрузка на опоры");
  expect(await screen.findByText("Связано с «Нагрузка на опоры»")).toBeInTheDocument();
  expect(notesMock.sent).toEqual([[`/marks/${LINK.id}/answer`, { answer: "bound", to: ref(21) }]]);
});

test("the name in the line says that it is somebody else, or nobody", async () => {
  const user = await open({ catalyst: did(ANNA) });
  await press(user, "Анна Белова");
  expect((await screen.findAllByRole("menuitem")).map((x) => x.textContent)).toEqual([
    "Открыть",
    "Другой человек…",
    "Это не человек",
  ]);
  await press(user, "Это не человек", "menuitem");
  expect(await screen.findByText("Анна Белова — не человек")).toBeInTheDocument();
  expect(notesMock.sent).toEqual([[`/records/${N1}/person`, { person: ref(11) }]]);
});

test("«Перепроверить» of the menu leaves a line that can be taken away", async () => {
  server.use(...chatHandlers(sampleTalk()));
  const user = await open({});
  await press(user, "Ещё");
  await press(user, "Перепроверить", "menuitem");
  expect(await screen.findByText("Каталист перепроверит")).toBeInTheDocument();
  await press(user, "Ещё");
  await screen.findByRole("menuitem", { name: "Скопировать ссылку" });
  expect(screen.queryByRole("menuitem", { name: "Перепроверить" })).toBeNull(); // once is enough
  await user.keyboard("{Escape}");
  await press(user, "Не нужно");
  await waitFor(() => expect(screen.queryByText("Каталист перепроверит")).toBeNull());
});

test("«Перепроверить» of the menu sends one's own text that waits first", async () => {
  const went: string[] = [];
  const text = { target: "atom" as const, payload: views[N1].payload, record_id: N1.slice(4) };
  server.use(
    http.post("/api/v1/records/:ref/marks", () => {
      went.push("look");
      return undefined;
    }),
  );
  const user = await open({});
  act(() => {
    enqueue({
      label: "Мачта",
      what: "Мачта",
      kind: "note",
      about: [],
      body: { proposals: [text], links: [] },
      run: async () => void went.push("text"),
    });
  });
  await press(user, "Ещё");
  await press(user, "Перепроверить", "menuitem");
  expect(await screen.findByText("Каталист перепроверит, когда его включат")).toBeInTheDocument();
  expect(went).toEqual(["text", "look"]);
});

test.each([
  ["ru", "Каталист перепроверит, когда подключится", "Не нужно"],
  ["en", "Catalyst will check again once connected", "Not needed"],
])("a pending check without an account can still be cancelled: %s", async (language, text, cancel) => {
  await i18n.changeLanguage(language);
  server.use(...chatHandlers(undefined, { signedOut: ["claude", "openai"] }));
  const user = await open({ marks: [{ id: id(4), kind: "again", state: "open" }] });
  expect(await screen.findByText(text)).toBeVisible();
  expect(screen.queryByText(i18n.t("notes.waits"))).toBeNull();
  await user.click(screen.getByRole("button", { name: cancel }));
  await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  expect(screen.queryByRole("button", { name: cancel })).toBeNull();
});

test("what he left is one short line without a button", async () => {
  const left = [{ say: "Поставь тег опоры", why: "rights" as const }];
  await open({
    catalyst: { ...did(), changeset: null, left },
    marks: [{ id: id(4), kind: "again", state: "same" }],
  });
  expect(await screen.findByText("Каталист здесь не пишет")).toBeInTheDocument();
  expect(screen.getByText("Каталист перепроверил, всё сходится")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Вернуть|Не нужно/ })).toBeNull();
});

test("a question answered in another window goes, and the page says so", async () => {
  notesMock.closed = true;
  const user = await open({ marks: [WHO] });
  await press(user, "Не человек");
  expect(await screen.findByText("Вопрос уже закрыт.")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Тимур — кто это?")).toBeNull());
});
