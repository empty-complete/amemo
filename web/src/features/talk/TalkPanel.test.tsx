import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import * as auth from "../../api/auth";
import { api } from "../../api/client";
import { i18n } from "../../app/i18n";
import { MAIN_CRYSTAL } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { sampleTalk, type Talk } from "../../mocks/talk";
import { watchPlays } from "../../test/played";
import { renderWithApp } from "../../test/render";
import { crystalSignals } from "../../ui/crystal/signals";
import { ownerKey, showContext } from "../chat/context";
import { settingsWindow, useSettingsWindow } from "../settings/store";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import type { Offer } from "./rows";
import TalkPanel from "./TalkPanel";
import Watch from "./Watch";

const TALK = "/api/v1/chat/conversations/:slot";
const REPLY = "Sample reply / Ответ на примере";
const ASKED = "Сколько датчиков?";

/** The sample talk with an answer to its last question. Each test has its own: the window remembers the last pictures
 * of a talk and sends them once more. */
function usual(more: Partial<Talk> = {}): Talk {
  const talk = { ...sampleTalk(), unanswered: [], jobs: [], ...more };
  const thread = crypto.randomUUID();
  return {
    ...talk,
    thread: { ...talk.thread, id: thread },
    turns: talk.turns.map((turn) => ({ ...turn, thread })),
    unanswered: talk.unanswered.map((question) => ({ ...question, thread })),
  };
}
/** An answer the mock of the service does not make by itself. */
async function reply(request: Request, more: object) {
  const { client_key, message, thread } = (await request.json()) as Record<string, string>;
  const last = sampleTalk().turns.at(-1);
  return HttpResponse.json({ ...last, id: client_key, question: message, thread, ...more });
}

/** The answer waits until the test lets it come. */
function gate(answer?: () => ReturnType<typeof problem>) {
  let open = () => {};
  const wait = new Promise<void>((done) => {
    open = done;
  });
  const post = http.post(TALK, () => wait.then(answer), { once: true });
  return { open: () => open(), post };
}

/** The service has started anew under the open page. helps: it knows the window again after one more GET /session. */
function restarted(helps: boolean) {
  const asked: string[] = [];
  const base = crypto.randomUUID();
  let old = true;
  const handlers = [
    http.get("/api/v1/session", () => {
      if (asked.length && helps) old = false;
      return HttpResponse.json({ ...session, base, local: true });
    }),
    http.post(TALK, async ({ request }) => {
      asked.push(((await request.clone().json()) as { message: string }).message);
      return old ? problem(403, "session_old") : undefined;
    }),
  ];
  return { asked, handlers, owner: ownerKey(base, session.agent) };
}

/** The words of this person a new load of the page puts back into the fields. */
function kept(owner: string) {
  window.dispatchEvent(new Event("pagehide"));
  const rows: [string, { text: string }][] = JSON.parse(sessionStorage.getItem("amemo.chat.drafts") ?? "[]");
  return rows.filter(([key]) => JSON.parse(key)[0] === owner).map(([, { text }]) => text);
}

/** The panel with the shell around it: what it leaves behind when it is folded, its messages, the settings. */
function Page() {
  const [open, setOpen] = useState(true);
  const settings = useSettingsWindow();
  return (
    <>
      {open ? (
        <TalkPanel pressed onClose={() => setOpen(false)} />
      ) : (
        <button type="button" onClick={() => setOpen(true)}>
          Открыть
        </button>
      )}
      <UndoToasts />
      <Watch />
      <p data-testid="settings">{settings}</p>
    </>
  );
}

const inPanel = async () => within(await screen.findByRole("region", { name: "Каталист" }));
/** over: answers of the service that are other ones in this test. */
async function start(talk?: Talk, ...over: Parameters<typeof server.use>) {
  // another base is another person: nothing is left over from the test before
  const base = crypto.randomUUID();
  server.use(
    ...over,
    ...chatHandlers(talk),
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, base })),
  );
  const app = await renderWithApp(<Page />);
  const panel = await inPanel();
  if (talk) await panel.findByText("Какая погрешность у Т-1?");
  return { ...app, user: userEvent.setup(), panel, owner: ownerKey(base, session.agent) };
}
type Panel = Awaited<ReturnType<typeof inPanel>>;
const fieldOf = (panel: Panel) => panel.findByRole("textbox", { name: "Ваш вопрос" });
const him = (panel: Panel) => within(panel.getByRole("group", { name: "Каталист" }));
const figures = () => [...document.querySelectorAll<HTMLElement>("[data-catalyst]")];

afterEach(() => {
  vi.restoreAllMocks();
  resetQueue();
  settingsWindow.close();
  sessionStorage.clear();
});

test("an empty talk is he, two lines and three questions; a question stands there before its answer", async () => {
  const late = gate();
  const { panel, user } = await start(usual(), late.post);
  const brand = panel.getByText("catalyst");
  expect(brand).toHaveClass("brand");
  expect(brand).toHaveAttribute("aria-hidden", "true");
  const head = brand.closest("header");
  expect(head).toContainElement(panel.getByRole("heading", { name: /Что у меня есть о датчиках/ }));
  expect(head).not.toHaveTextContent(/модель|model|claude|opus|sonnet|gpt/i);
  expect(head?.querySelector("[data-catalyst]")).toBeNull();
  await user.click(panel.getByRole("button", { name: "Новый разговор" }));
  expect(await panel.findByText(/^Я Каталист\s*Спросите о своих записях$/)).toBeInTheDocument();
  const first = within(panel.getByRole("list", { name: "Спросите о своих записях" }));
  expect(first.getAllByRole("button")).toHaveLength(3);
  expect(figures().map((el) => el.style.getPropertyValue("--cr-size"))).toEqual(["128px"]);
  expect(figures()[0]?.closest("[data-tip]")).toBeNull();
  // the circle he has in the bar and in the column
  act(() => crystalSignals.set({ dot: "needs" }));
  expect(figures()[0]).toHaveAttribute("data-dot", "needs");
  act(() => crystalSignals.reset());
  expect(panel.queryByRole("button", { name: "Новый разговор" })).toBeNull();

  await user.click(first.getByRole("button", { name: "Что нового за неделю?" }));
  const mine = panel.getByRole("article", { name: "Вы" });
  expect(mine).toHaveTextContent("Что нового за неделю?");
  // the time he thinks runs where the time of sending will stand
  expect(within(mine).getByText(/^0:0\d$/)).toHaveTextContent(/^[◴◷◶◵]0:0\d$/);
  expect(him(panel).getByText("Думает…")).toBeInTheDocument();
  expect(figures().map((el) => el.style.getPropertyValue("--cr-size"))).toEqual(["40px"]);
  late.open();
  expect(await panel.findByText(REPLY)).toBeInTheDocument();
  expect(panel.queryByText("Думает…")).toBeNull();
  expect(panel.queryByText(/^0:0\d$/)).toBeNull();
});

test("the first words of the answer give the clock's place back to the time of sending", async () => {
  const unanswered = sampleTalk().unanswered.filter((q) => q.state === "working");
  const { panel } = await start(
    usual({ unanswered }),
    http.get(`${TALK}/turns/:id/events`, () =>
      HttpResponse.json({ stage: "answering", text: "Начало ответа" }),
    ),
  );
  expect(await panel.findByText("Начало ответа")).toBeInTheDocument();
  const mine = panel.getAllByRole("article", { name: "Вы" }).at(-1);
  expect(mine?.querySelector(".tbub__hand")).toBeNull();
  expect(mine?.querySelector("time")).toHaveClass("tbub__time");
});

test("he answers on while the panel is folded, and the words of the field wait for him", async () => {
  const late = gate();
  const { panel, user } = await start(usual(), late.post);
  const field = await fieldOf(panel);
  await user.type(field, `${ASKED}{Enter}`);
  expect(panel.getByText(ASKED)).toBeInTheDocument();
  expect(field).toHaveValue("");
  expect(panel.queryByRole("alert")).toBeNull();
  // he takes one question at a time: this one stays where it is, and a line says why
  await user.type(field, "А ветер?{Enter}");
  expect(panel.getByRole("alert")).toHaveTextContent("Не отправлено: ещё отвечает");
  expect(field).toHaveValue("А ветер?");

  await user.click(panel.getByRole("button", { name: "Свернуть панель: Каталист" }));
  expect(screen.queryByRole("region", { name: "Каталист" })).toBeNull();
  late.open();
  await user.click(screen.getByRole("button", { name: "Открыть" }));
  const again = await inPanel();
  expect(await again.findByText(REPLY)).toBeInTheDocument();
  expect(again.getAllByText(ASKED)).toHaveLength(1);
  expect(await fieldOf(again)).toHaveValue("А ветер?");
  expect(again.queryByRole("alert")).toBeNull();
});

test("a question typed while he answers stays in the field, also when a work has begun after his question", async () => {
  const talk = usual();
  let open = () => {};
  const wait = new Promise<void>((done) => {
    open = done;
  });
  const post = http.post(TALK, async ({ request }) => {
    const { client_key: id = "", message: question = "" } = (await request.json()) as Record<string, string>;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const asked = { id, thread: talk.thread.id, question, task: "ask" as const, created_at: at(0) };
    talk.unanswered.push({ ...asked, state: "working", stage: "answering", reason: null });
    talk.jobs.push(...sampleTalk().jobs.map((job) => ({ ...job, created_at: at(1000) })));
    await wait;
    return problem(409, "stopped");
  });
  const { panel, user, client } = await start(talk, post);
  const field = await fieldOf(panel);
  await user.type(field, `${ASKED}{Enter}`);
  await waitFor(() => expect(talk.jobs).toHaveLength(1));
  await client.invalidateQueries();
  expect(await panel.findByText(/^Сравни паспорт 2019 года/)).toBeInTheDocument();
  await user.type(field, "А ветер?{Enter}");
  expect(panel.getByText("Не отправлено: ещё отвечает")).toBeInTheDocument();
  expect(field).toHaveValue("А ветер?");
  open();
});

test("a stopped question stays with one way to ask it again", async () => {
  const late = gate(() => problem(409, "stopped"));
  const stop = http.post(`${TALK}/stop`, () => {
    late.open();
    return HttpResponse.json({ stopped: true });
  });
  const { panel, user } = await start(usual(), late.post, stop);
  await user.type(await fieldOf(panel), `${ASKED}{Enter}`);
  // the round button has two faces: the square while he works and the field is empty, the arrow else
  await user.click(panel.getByRole("button", { name: "Остановить" }));
  expect(await him(panel).findByText("Остановлено")).toBeInTheDocument();
  expect(panel.getByRole("button", { name: "Отправить" })).toBeInTheDocument();
  await user.click(him(panel).getByRole("button", { name: "Повторить" }));
  expect(await panel.findByText(REPLY)).toBeInTheDocument();
  expect(panel.getAllByText(ASKED)).toHaveLength(1);
});

test("after a restart of the service the question goes once more by itself, with no error", async () => {
  const { asked, handlers } = restarted(true);
  const { panel, user } = await start(usual(), ...handlers);
  await user.type(await fieldOf(panel), `${ASKED}{Enter}`);
  expect(await panel.findByText(REPLY)).toBeInTheDocument();
  expect(asked).toEqual([ASKED, ASKED]);
  expect(panel.queryByRole("alert")).toBeNull();
});

test("a window that stays out of date says so with one button, and its new load keeps the question", async () => {
  const { handlers, owner } = restarted(false);
  const { panel, user } = await start(usual(), ...handlers);
  await user.type(await fieldOf(panel), `${ASKED}{Enter}`);
  expect(await him(panel).findByRole("alert")).toHaveTextContent("Окно устарело.");
  const buttons = him(panel).getAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toEqual(["Обновить"]);
  expect(kept(owner)).toEqual([ASKED]);
});

test("a new load of the page keeps a question that failed, not one he is answering", async () => {
  const late = gate(() => problem(503, "timeout"));
  const { panel, user, owner } = await start(usual(), late.post);
  await user.type(await fieldOf(panel), ASKED);
  expect(kept(owner)).toEqual([ASKED]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(kept(owner)).toEqual([]));
  late.open();
  expect(await him(panel).findByRole("alert")).toBeInTheDocument();
  expect(kept(owner)).toEqual([ASKED]);
});

test("a question for a full talk goes on in a new one by itself", async () => {
  const full = http.post(TALK, () => problem(409, "thread_full"), { once: true });
  const { panel, user } = await start(usual(), full);
  await user.type(await fieldOf(panel), `${ASKED}{Enter}`);
  expect(await panel.findByRole("button", { name: `Разговоры. Открыт: ${ASKED}` })).toBeInTheDocument();
  expect(await panel.findByText(REPLY)).toBeInTheDocument();
  expect(panel.getAllByRole("article", { name: "Вы" })).toHaveLength(1);
  expect(panel.queryByRole("alert")).toBeNull();
  expect(await fieldOf(panel)).toHaveFocus();
});

test("an answer of an own model that cannot search says so", async () => {
  const files = [{ id: crypto.randomUUID(), kind: "text", name: "замеры.txt", read: 12, total: 80 } as const];
  const [, ...turns] = sampleTalk().turns.slice(0, 3);
  const blind = { sources: [], without_search: true };
  const said = turns.map((turn, i) => ({ ...turn, ...blind, files: i ? files : [] }));
  const { panel } = await start(usual({ turns: said }));
  expect(await panel.findByText("Без поиска в записях")).toBeVisible();
  expect(panel.getByText("замеры.txt · Прочитано страниц: 12 из 80 · Без поиска в записях")).toBeVisible();
});

test("a file that cannot go stays in the field with its reason, the others leave with the question", async () => {
  const good = new File(["ветер 4 м/с"], "замеры.txt", { type: "text/plain" });
  const bad = new File(["0"], "прибор.bin");
  const file = { id: crypto.randomUUID(), kind: "text", name: good.name, type: good.type, size: 9, pages: 1 };
  vi.spyOn(auth, "apiFetch").mockImplementation(async (_path, init) => {
    const sent = init?.body instanceof FormData ? init.body.get("file") : null;
    const fits = sent instanceof File && sent.name === good.name;
    return fits ? HttpResponse.json(file, { status: 201 }) : problem(415, "unsupported_file");
  });
  const asks: unknown[] = [];
  const post = http.post(TALK, async ({ request }) => {
    asks.push(((await request.clone().json()) as { files?: string[] }).files);
    return reply(request, { files: [{ ...file, read: 12, total: 80 }], answer: REPLY, sources: [] });
  });
  const { panel, user } = await start(usual(), post);
  const field = await fieldOf(panel);
  await user.upload(panel.getByLabelText("Добавить файл", { selector: "input" }), [good, bad]);
  expect(await panel.findByText("Такой файл не читается")).toBeInTheDocument();
  await waitFor(() => expect(panel.getByText("замеры.txt").closest("li")).not.toHaveAttribute("aria-busy"));
  await user.type(field, "Что в файле?{Enter}");
  const asked = panel.getAllByRole("article", { name: "Вы" }).at(-1);
  expect(asked).toHaveTextContent("замеры.txt");
  expect(asked).not.toHaveTextContent("прибор.bin");
  expect(await panel.findByText(REPLY)).toBeInTheDocument();
  const pages = await panel.findByText(/замеры.txt · Прочитано страниц/);
  expect(pages.textContent).toBe("замеры.txt · Прочитано страниц: 12\u00a0из\u00a080");
  expect(asks).toEqual([[file.id]]);
  expect(panel.getByText("Такой файл не читается")).toBeInTheDocument();
});

test("a picture goes with the next question too: it is drawn once, and asked again it goes as it went", async () => {
  // jsdom draws no files
  Object.assign(URL, { createObjectURL: () => "blob:local", revokeObjectURL: () => undefined });
  vi.spyOn(auth, "apiFetch").mockImplementation(async () =>
    HttpResponse.json({ id: crypto.randomUUID(), kind: "image" }, { status: 201 }),
  );
  type Asked = { client_key: string; message: string; files?: string[]; repeat_pictures?: boolean };
  const asks: Asked[] = [];
  const talk = usual();
  const post = http.post(TALK, async ({ request }) => {
    const body = (await request.json()) as Asked;
    asks.push(body);
    const kept = {
      id: body.client_key,
      thread: talk.thread.id,
      question: body.message,
      task: "ask" as const,
      created_at: new Date().toISOString(),
      files: (body.files ?? []).map((id) => ({ id, kind: "image" as const, repeated: body.repeat_pictures })),
    };
    if (asks.length === 2) {
      talk.unanswered.push({ ...kept, state: "failed", stage: null, reason: "timeout" });
      return problem(503, "timeout");
    }
    const turn = { ...kept, answer: REPLY, sources: [], followups: [] };
    talk.turns.push(turn);
    return HttpResponse.json(turn);
  });
  const { panel, user, client } = await start(talk, post);
  const field = await fieldOf(panel);
  const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "image.png");
  await user.upload(panel.getByLabelText("Добавить файл", { selector: "input" }), png);
  await waitFor(() => expect(panel.getByText("image.png").closest("li")).not.toHaveAttribute("aria-busy"));
  await user.type(field, "Что на снимке?{Enter}");
  expect(await panel.findByText(REPLY)).toBeInTheDocument();

  await user.type(field, "А справа?{Enter}");
  await him(panel).findByRole("button", { name: "Повторить" });
  // the service tells about the failed question itself
  await waitFor(() => expect(client.isFetching({ queryKey: ["owner-chat"] })).toBe(0));
  await user.click(him(panel).getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(panel.getAllByText(REPLY)).toHaveLength(2));
  expect(asks.map((one) => !!one.repeat_pictures)).toEqual([false, true, true]);
  expect(asks[2]?.client_key).toBe(asks[1]?.client_key);
  expect(panel.getAllByRole("img", { name: "image.png" })).toHaveLength(1);
});

test("a question that goes back into the field is about the same records and words when it is sent again", async () => {
  const id = crypto.randomUUID();
  const items = [{ id, label: "Мачта" }];
  const found = http.get("/api/v1/catalyst/dialogue/mentions", () =>
    HttpResponse.json({ items, next: null }),
  );
  const about: unknown[] = [];
  const post = http.post(TALK, async ({ request }) => {
    const { seen, selected } = (await request.clone().json()) as { seen?: string[]; selected?: string };
    about.push([seen, selected]);
    return about.length === 1 ? problem(409, "chat_busy") : undefined;
  });
  const { panel, user, owner } = await start(usual(), found, post);
  const open = crypto.randomUUID();
  const close = showContext(owner, [{ kind: "draft", atom: open, quote: "запасной трос" }]);
  const field = await fieldOf(panel);
  // user-event reads «[[» as one «[»
  await user.type(field, "Что про [[[[Мач");
  await user.click(await panel.findByRole("option", { name: "Мачта" }));
  await user.type(field, "{Enter}");
  await waitFor(() => expect(field).toHaveValue("Что про [[Мачта]]"));
  await user.type(field, "{Enter}");
  const once = [[`atm:${id}`, `atm:${open}`], "запасной трос"];
  await waitFor(() => expect(about).toEqual([once, once]));
  close();
});

test("selected words go with one question, and with it again when it failed", async () => {
  type Asked = { client_key: string; seen?: string[]; selected?: string };
  const asks: Asked[] = [];
  const post = http.post(TALK, async ({ request }) => {
    asks.push((await request.clone().json()) as Asked);
    if (asks.length === 1) return problem(503, "timeout");
    const now = new Date().toISOString();
    return reply(request, { answer: REPLY, sources: [], followups: ["А ветер?"], created_at: now });
  });
  const { panel, user, owner, client } = await start(usual(), post);
  const atom = crypto.randomUUID();
  const select = () => showContext(owner, [{ kind: "draft", atom, quote: "запасной трос" }]);
  const offered = () => panel.findByRole("button", { name: "А ветер?" });
  let close = select();
  const field = await fieldOf(panel);
  await user.type(field, "Что это?{Enter}");
  await him(panel).findByRole("button", { name: "Повторить" });
  await waitFor(() => expect(client.isFetching({ queryKey: ["owner-chat"] })).toBe(0));
  await user.click(him(panel).getByRole("button", { name: "Повторить" }));
  await user.click(await offered());
  await waitFor(() => expect(asks).toHaveLength(3));
  await offered();
  // selected once more: a question offered under the answer takes the words as a typed one does
  close();
  close = select();
  await user.click(await offered());
  await waitFor(() => expect(asks).toHaveLength(4));
  await offered();
  await user.type(field, "А теперь?{Enter}");
  await waitFor(() => expect(asks).toHaveLength(5));
  const words = [undefined, "запасной трос"];
  expect(asks.map((one) => words.indexOf(one.selected))).toEqual([1, 1, 0, 1, 0]);
  expect(asks.every((one) => one.seen?.join() === `atm:${atom}`)).toBe(true);
  expect(asks[1]?.client_key).toBe(asks[0]?.client_key);
  close();
});

test("a thought put together waits on its card: nothing is written before the arrow, and it can be taken back", async () => {
  const written: { title?: string }[] = [];
  const note = http.post(`${TALK}/turns/:id/note`, async ({ request }) => {
    written.push((await request.clone().json()) as { title?: string });
    return written.length === 1 ? problem(409, "busy") : undefined;
  });
  const { panel, user } = await start(usual(), note);
  const field = await fieldOf(panel);
  const answers = panel.getAllByRole("article", { name: "Каталист" }).length;
  await user.type(field, "Зафиксируй это{Enter}");
  const card = within(await panel.findByRole("region", { name: "Новая запись" }));
  expect(await card.findByText("Запасной трос смазать до мая.")).toBeInTheDocument();
  // its words are not said a second time in a bubble
  expect(panel.getAllByRole("article", { name: "Каталист" })).toHaveLength(answers);
  await user.type(card.getByRole("textbox", { name: "Название" }), " мачты");
  await user.click(await card.findByRole("button", { name: /^Куда записать:/ }));
  const places = within(await screen.findByRole("dialog", { name: "Куда записать" }));
  await user.click(await places.findByRole("row", { name: "Проекты" }));
  expect(written).toEqual([]);
  await user.click(places.getByRole("button", { name: "Выбрать" }));
  expect(await card.findByRole("button", { name: /Куда записать: .*Проекты/ })).toBeVisible();

  await user.click(card.getByRole("button", { name: "Записать" }));
  expect(await card.findByRole("alert")).toBeInTheDocument();
  const played = watchPlays();
  await user.click(card.getByRole("button", { name: "Записать" }));
  const result = await card.findByText("Записано в «Проекты»");
  // the card stands where it stood, and its foot shows what came of it
  expect(played.some(({ el, from }) => el.contains(result) && from.opacity === 0)).toBe(true);
  expect(card.getByRole("link", { name: "Запасной трос мачты" })).toBeInTheDocument();
  expect(written.map((one) => one.title)).toEqual(["Запасной трос мачты", "Запасной трос мачты"]);

  await user.click(card.getByRole("button", { name: "Отменить" }));
  expect(await card.findByRole("textbox", { name: "Название" })).toHaveValue("Запасной трос мачты");
  // a newer card puts the one that still waits aside
  await user.type(field, "Зафиксируй ещё раз{Enter}");
  const old = (await panel.findByText("Не записано")).closest("li");
  expect(panel.getAllByRole("region", { name: "Новая запись" })).toHaveLength(1);
  expect(old && within(old).getByRole("button", { name: "Вернуть" })).toBeInTheDocument();
});

test("words that could not be written at once say why on their card; a record changed since is not taken back", async () => {
  const talk = usual();
  const said: Offer = {
    id: crypto.randomUUID(),
    how: "said",
    title: "Трос",
    text: "Трос.",
    links: [],
    crystal: null,
    folder: null,
    record: `atm:${crypto.randomUUID()}`,
    state: "written",
    settled: true,
  };
  const last = talk.turns.at(-1);
  if (last) Object.assign(last, { question: "Запиши: Трос провисает.", answer: said.text, offer: said });
  const refused = { ...said, record: null, state: "offered", settled: false, refused: "too_large" };
  const post = http.post(TALK, ({ request }) => reply(request, { answer: said.text, offer: refused }));
  const { panel, user } = await start(talk, post);
  const old = within(await panel.findByRole("region", { name: "Новая запись" }));
  expect(old.getByRole("link", { name: "Трос" })).toBeInTheDocument();
  expect(old.getAllByText(/^Трос\.?$/)).toHaveLength(1);
  expect(old.queryByRole("button", { name: "Отменить" })).toBeNull();
  await user.type(await fieldOf(panel), "Запиши: Трос провисает.{Enter}");
  await waitFor(() => expect(panel.getAllByRole("region", { name: "Новая запись" })).toHaveLength(2));
  const card = panel.getAllByRole("region", { name: "Новая запись" }).at(-1);
  if (!card) throw new Error("no card");
  const offered = within(card);
  expect(card.querySelector(".tnote__x")).toBeNull();
  expect(offered.getByRole("button", { name: "Править" })).toBeInTheDocument();
  expect(offered.getByRole("alert")).not.toBeEmptyDOMElement();
  expect(offered.getByRole("button", { name: "Записать" })).toBeInTheDocument();
  const title = offered.getByRole("textbox", { name: "Название" });
  await user.type(title, ".");
  expect(card.querySelector(".tnote__x")).toBeNull();
  await user.type(title, " Ещё");
  expect(await offered.findByText("Трос.")).toBeInTheDocument();
});

test("a check begins with its card, about the crystal the person has called; put away, it can be had back", async () => {
  let ready = () => {};
  const wait = new Promise<void>((done) => {
    ready = done;
  });
  const looked: unknown[] = [];
  const look = http.post("/api/v1/catalyst/revision/preview", async ({ request }) => {
    const { scope } = (await request.json()) as { scope: { crystals: string[]; atoms: null } };
    looked.push(scope);
    await wait;
    const cost = { atoms: 25, mode: "incremental", max_calls: 9, max_cost: 0, days: 6 };
    return HttpResponse.json({ ...cost, report: crypto.randomUUID(), scope, crystal_names: ["Основной"] });
  });
  const text = "Проверь кристалл «Основной»";
  const card = { links: [], crystal: null, folder: null, record: null, state: "offered" };
  const offer = { ...card, id: crypto.randomUUID(), how: "check", title: "", text };
  const talk = usual();
  const last = talk.turns.at(-1);
  if (last) Object.assign(last, { question: text, answer: "Проверить записи?", offer });
  const { panel, user } = await start(talk, look);
  expect(await panel.findByText("Проверить записи?")).toHaveAttribute("role", "status");
  ready();
  const ask = within(await panel.findByRole("region", { name: "Проверить кристалл «Основной»?" }));
  expect(ask.getByText("25 записей")).toBeInTheDocument();
  expect(ask.getByText("Займёт около 6 дней")).toBeInTheDocument();
  expect(panel.queryByText("Проверить записи?")).toBeNull();
  expect(ask.queryByRole("checkbox")).toBeNull();
  expect(looked).toEqual([{ crystals: [MAIN_CRYSTAL], atoms: null }]);
  await user.click(ask.getByRole("button", { name: "Отмена" }));
  expect(await panel.findByText("Отменено")).toBeInTheDocument();
  await user.click(panel.getByRole("button", { name: "Вернуть" }));
  expect(await panel.findByRole("button", { name: "Начать" })).toBeInTheDocument();
});

test("an answer is written down by one press and taken back from the message", async () => {
  const written: { title: string; text: string }[] = [];
  const note = http.post(`${TALK}/turns/:id/note`, async ({ request }) => {
    written.push((await request.clone().json()) as (typeof written)[number]);
  });
  const { panel, user } = await start(usual(), note);
  await user.click(panel.getByRole("button", { name: "Записать" }));
  expect(await screen.findByText("Записано в «Основной»")).toBeInTheDocument();
  expect(him(panel).getByRole("img", { name: "Записано" })).toBeInTheDocument();
  expect(him(panel).queryByRole("button", { name: "Записать" })).toBeNull();
  // under its theme, with its links
  expect(written).toHaveLength(1);
  expect(written[0]?.title).toBe("Мачта");
  expect(written[0]?.text).toContain("[[atm:");
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await him(panel).findByRole("button", { name: "Записать" })).toBeInTheDocument();
});

test("the menu of a bubble has two deeds; the records of an answer are links", async () => {
  const { panel, user } = await start(usual());
  // the words of the first answer lead to one of its three records
  const link = await panel.findByRole("link", { name: "давление" });
  const answer = link.closest("article");
  if (!answer) throw new Error("no bubble");
  const more = within(answer).getByRole("button", { name: "Ещё 2 записи" });
  await user.click(more);
  expect(more).toHaveAttribute("aria-expanded", "true");
  expect(within(answer).getByRole("link", { name: "Датчик влажности В-2" })).toBeInTheDocument();
  fireEvent.contextMenu(answer);
  const menu = within(await screen.findByRole("menu", { name: "Действия" }));
  const deeds = menu.getAllByRole("menuitem").map((item) => item.textContent?.trim());
  expect(deeds).toEqual(["Копировать", "Записать"]);
});

test("an order to join duplicates reads his earlier card of the pair and the records once more", async () => {
  const one = { revision: 1, label: "Лунина А. П.", kind: "person" };
  const [a, b] = [1, 2].map(() => ({ ...one, ref: `atm:${crypto.randomUUID()}` }));
  const pair = { a, b, rule: "same_name", item: null, clear: true, claim: null };
  const talk = usual();
  const last = talk.turns.at(-1);
  if (last) Object.assign(last, { answer: "Одна пара.", duplicates: [{ ...pair, state: "open" }] });
  const said = "Объединено: 1. Отменить можно в записи.";
  const post = http.post(TALK, async ({ request }) => {
    if (last) Object.assign(last, { duplicates: [{ ...pair, state: "merged" }] });
    const { client_key: id = "", message: question = "" } = (await request.json()) as Record<string, string>;
    const now = new Date().toISOString();
    const turn = { id, question, thread: talk.thread.id, task: "ask" as const, answer: said, sources: [] };
    talk.turns.push({ ...turn, followups: [], created_at: now, answered_at: now });
    return HttpResponse.json(talk.turns.at(-1));
  });
  const { panel, user, client } = await start(talk, post);
  const card = within(await panel.findByRole("region", { name: "Лунина А. П. · Лунина А. П." }));
  const deeds = card.getAllByRole("button").map((button) => button.textContent);
  expect(deeds).toEqual(["Оставить обе", "Объединить"]);
  client.setQueryData(["records", "list"], {});
  await user.type(await fieldOf(panel), "Объедини дубликаты{Enter}");
  expect(await panel.findByText(said)).toBeInTheDocument();
  expect(await card.findByText("Записи объединены.")).toBeInTheDocument();
  expect(card.queryByRole("button")).toBeNull();
  expect(client.getQueryState(["records", "list"])?.isInvalidated).toBe(true);
});

test("a hidden answer says why in one line, and nothing is offered after it", async () => {
  const talk = usual();
  const last = talk.turns.at(-1);
  if (last) Object.assign(last, { answer: "", sources: [], withheld: true });
  const { panel } = await start(talk);
  expect(panel.getByText("Ответ скрыт: в нём была запись, которую вы больше не видите")).toBeInTheDocument();
  expect(panel.queryByRole("button", { name: "Когда проверить крепление?" })).toBeNull();
});

test("a talk is renamed in its place, and a deleted one comes back whole", async () => {
  const { panel, user } = await start(usual());
  const named = (name: string) => panel.findByRole("button", { name: `Разговоры. Открыт: ${name}` });
  await user.click(await named("Что у меня есть о датчиках?"));
  await user.click(await screen.findByRole("menuitem", { name: "Переименовать" }));
  const name = panel.getByRole("textbox", { name: "Название разговора" });
  await user.clear(name);
  await user.type(name, "Датчики{Enter}");
  await user.click(await named("Датчики"));
  await user.click(await screen.findByRole("menuitem", { name: "Удалить «Датчики»" }));
  // the message stands over the field of the talk
  expect((await screen.findByText("Разговор удалён")).closest(".undo-stack__talk")).toBeInTheDocument();
  // it was the only one: no name and nothing to choose, only he, who says who he is
  expect(await panel.findByText(/^Я Каталист/)).toBeInTheDocument();
  expect(panel.queryByRole("heading")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await named("Датчики")).toBeInTheDocument();
  expect(await panel.findByText("Почему мачта два метра?")).toBeInTheDocument();
});

/** The accounts are read until the test lets them come. */
function reading() {
  let come = () => {};
  const wait = new Promise<void>((done) => {
    come = done;
  });
  return { accounts: http.get("/api/v1/chat/providers", () => wait), release: () => come() };
}

test("the button that comes late leaves the cursor in the name that is being typed", async () => {
  const { accounts, release } = reading();
  const none = {
    enabled: false,
    paused: false,
    independent_review: false,
    catalyst_enabled: true,
    activity: { state: "disconnected", reason: null },
    agents: [],
  };
  const { panel, user } = await start(
    usual(),
    accounts,
    http.get("/api/v1/chat/agents", () => HttpResponse.json(none)),
  );
  await user.click(await panel.findByRole("button", { name: /^Разговоры\. Открыт/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Переименовать" }));
  const name = panel.getByRole("textbox", { name: "Название разговора" });
  await user.clear(name);
  await user.keyboard("Датч");
  release();
  expect(await panel.findByRole("button", { name: "Включить" })).toBeVisible();
  expect(name).toHaveFocus();
  await user.keyboard("ики{Enter}");
  expect(await panel.findByRole("button", { name: "Разговоры. Открыт: Датчики" })).toBeInTheDocument();
});

test("the open talk stays readable while the accounts are checked after disconnecting", async () => {
  const { accounts, release } = reading();
  const { panel, client } = await start(usual(), accounts);
  await fieldOf(panel);
  const question = panel.getByText("Какая погрешность у Т-1?");
  try {
    await api.PUT("/chat/agents", { body: { slot: "linker", profile: null } });
    await client.invalidateQueries({ queryKey: ["chat-agents"] });
    await waitFor(() => expect(panel.queryByRole("textbox")).toBeNull());
    expect(panel.getByRole("heading", { name: /Что у меня есть о датчиках/ })).toBeVisible();
    expect(question).toBeVisible();
    expect(document.querySelector(".talk__foot")).toBeEmptyDOMElement();
  } finally {
    release();
  }
  expect(await panel.findByRole("button", { name: "Включить" })).toBeVisible();
});

test("signed in without an agent, the talk can turn on the available program", async () => {
  const { panel, user } = await start(undefined, ...chatHandlers(undefined, { signedOut: ["claude"] }));
  expect(await panel.findByText("Каталист выключен")).toBeInTheDocument();
  expect(panel.queryByRole("textbox")).toBeNull();
  await user.click(panel.getByRole("button", { name: "Включить" }));
  expect(await panel.findByRole("textbox", { name: "Ваша мысль" })).toBeVisible(); // nothing is written yet
  expect((await api.GET("/chat/agents")).data?.agents[0]?.client).toBe("codex");
});

test("the switch in a connected talk works without reading accounts or replacing the agent", async () => {
  const read = vi.fn();
  const { panel, client, user } = await start(
    usual(),
    http.get("/api/v1/chat/providers", () => {
      read();
    }),
    http.get("/api/v1/catalyst/settings", () => {
      read();
    }),
  );
  await fieldOf(panel);
  await api.PUT("/catalyst/settings", { body: { enabled: false } });
  await client.invalidateQueries({ queryKey: ["chat-agents"] });
  expect(await panel.findByText("Каталист выключен")).toHaveTextContent(i18n.t("error.code.catalyst_off"));
  await user.click(panel.getByRole("button", { name: "Включить" }));
  await fieldOf(panel);
  expect(read).not.toHaveBeenCalled();
  const state = (await api.GET("/chat/agents")).data;
  expect(state?.catalyst_enabled).toBe(true);
  expect(state?.agents[0]?.model).toBe("claude-opus-5-5");
});

test("an available agent restores the field despite an earlier signed-out account", async () => {
  const out = { signedOut: ["claude", "openai"] };
  const { panel, client } = await start(undefined, ...chatHandlers(undefined, out));
  await panel.findByText("Не подключён");
  // Only the agents are read again after signing in outside the panel.
  const body = { slot: "linker" as const, profile: "claude-code:claude-opus-5-5" };
  const { data } = await api.PUT("/chat/agents", { body });
  expect(data?.agents[0]?.available).toBe(true);
  await client.invalidateQueries({ queryKey: ["chat-agents"] });
  expect(await panel.findByRole("textbox", { name: "Ваша мысль" })).toBeVisible();
});

test("without an account there is one word and one button to the settings", async () => {
  const out = { signedOut: ["claude", "openai"] };
  const { panel, user } = await start(undefined, ...chatHandlers(undefined, out));
  expect(await panel.findByText("Не подключён")).toBeInTheDocument();
  expect(panel.queryByRole("textbox")).toBeNull();
  await user.click(panel.getByRole("button", { name: "Войти" }));
  expect(screen.getByTestId("settings")).toHaveTextContent("keeper");
});

test("with no program left the last work still says what it does and can be stopped", async () => {
  const jobs = sampleTalk().jobs.map((item) => ({
    ...item,
    created_at: new Date().toISOString(),
    answered_at: null,
    job: { ...item.job, state: "running" as const, steps: [] },
  }));
  const sent: unknown[] = [];
  const stop = http.post("/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
    sent.push(await request.json());
    return HttpResponse.json({ id: jobs[0]?.job.id, state: "cancelled", version: 4 });
  });
  const { panel, client, user } = await start(usual({ jobs }), stop);
  await fieldOf(panel);
  await api.PUT("/chat/agents", { body: { slot: "linker", profile: null } });
  await client.invalidateQueries({ queryKey: ["chat-agents"] });
  // the field goes, and with it the stop that stood beside it
  await waitFor(() => expect(panel.queryByRole("textbox")).toBeNull());
  expect(await panel.findByText("Идёт разбор")).toBeInTheDocument();
  await user.click(panel.getByRole("button", { name: "Остановить" }));
  await waitFor(() => expect(sent).toEqual([expect.objectContaining({ action: "cancel" })]));
});

test("stopping a review with Enter puts focus on the new no-answer line", async () => {
  const jobs = sampleTalk().jobs;
  const job = jobs[0]?.job;
  if (!job) throw new Error("no job");
  job.intent = "research";
  job.state = "waiting_user";
  job.proposal = {
    id: crypto.randomUUID(),
    step: "critique",
    switch: "provider_limit",
    clients: ["codex-api"],
    cost: 28,
  };
  job.steps = job.steps.map((s) => ({ ...s, step: "literature", role: "literature", result: {} }));
  const stop = http.post("/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
    const { action } = (await request.json()) as { action: string };
    if (action !== "cancel") return problem(409, "invalid_transition");
    job.state = "partial";
    job.version++;
    job.proposal = null;
    return HttpResponse.json({ id: job.id, state: job.state, version: job.version });
  });
  const { panel, user } = await start(usual({ jobs }), stop);
  (await panel.findByRole("button", { name: "Остановить" })).focus();
  await user.keyboard("{Enter}");
  const line = await panel.findByText("Нет ответа");
  await waitFor(() => expect(line).toHaveFocus());
});

function spentClaude(read_at: string) {
  const resets_at = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const windows = [{ kind: "session", percent: 100, resets_at, minutes: 300, scope: null }];
  const row = { provider: "claude", name: "Claude", client: "claude-code", state: "ok", read_at, windows };
  return http.get("/api/v1/chat/usage", () => HttpResponse.json({ providers: [row] }));
}

test.each([
  ["codex", "Лимит OpenAI кончился"],
  [undefined, "Лимит модели кончился"],
] as const)("a limit from history names only the original client (%s)", async (client, words) => {
  const limited = sampleTalk().unanswered.filter((q) => q.reason === "usage_limit");
  const created_at = new Date().toISOString();
  const unanswered = limited.map((q) => ({ ...q, id: crypto.randomUUID(), client, created_at }));
  const app = await start(usual({ unanswered }), spentClaude(created_at));
  await waitFor(() => expect(app.client.isFetching()).toBe(0));
  expect(await app.panel.findByText(words)).toBeVisible();
});

test("a question that ran into a limit waits, and another model answers it by itself", async () => {
  const talk = sampleTalk();
  const limited = talk.unanswered.find((question) => question.reason === "usage_limit");
  const read_at = new Date().toISOString();
  const { panel, client, user } = await start(
    usual({ unanswered: limited ? [{ ...limited, created_at: read_at }] : [] }),
    spentClaude(read_at),
  );
  expect(await panel.findByText(/Лимит Claude кончился,/)).toBeInTheDocument();
  expect(panel.getByRole("button", { name: "Сменить аккаунт" })).toBeInTheDocument();
  expect(panel.queryByText(REPLY)).toBeNull();
  await user.type(await fieldOf(panel), "А ветер?{Enter}");
  expect(await panel.findByText(/Не отправлено: лимит до/)).toBeInTheDocument();
  expect(panel.queryByRole("button", { name: "Остановить" })).toBeNull();
  expect(panel.getByRole("button", { name: "Отправить" })).toBeInTheDocument();
  await api.PUT("/chat/agents", { body: { slot: "linker", profile: "claude-code:claude-sonnet-5-5" } });
  await client.invalidateQueries({ queryKey: ["chat-agents"] });
  expect(await panel.findByText(REPLY)).toBeInTheDocument();
  expect(panel.queryByText(/Лимит Claude/)).toBeNull();
});
