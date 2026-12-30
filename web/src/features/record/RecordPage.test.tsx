import { EditorView } from "@codemirror/view";
import { createMemoryHistory, useLocation } from "@tanstack/react-router";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import * as Y from "yjs";
import { pageOf, tabs } from "../../app/tabs/store";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import objects from "../../mocks/fixtures/objects-b.json";
import views from "../../mocks/fixtures/records-b.json";
import session from "../../mocks/fixtures/session.json";
import similar from "../../mocks/fixtures/similar-a3.json";
import templates from "../../mocks/fixtures/templates.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { recordVersions, versionsMock } from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import { ownerKey, selectedOf, spendSelected, visible } from "../chat/context";
import { rememberTarget } from "../crystals/choice";
import DocumentQuestions from "../documents/DocumentQuestions";
import { liveStream } from "../live/stream";
import { runBlock, SAG } from "../text/runSample";
import { draftKey, loadDraft, saveDraft } from "../write/drafts";
import { type Draft, fromPayload, type Template } from "../write/proposal";
import { flushAll, landing, resetQueue, wayOf } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RecordPage } from "./RecordPage";
import { OPEN_MS } from "./useWriting";

vi.mock("../source/PdfPage", () => ({
  default: ({ page, url, quotes }: { page: number; url: string; quotes: string[] }) => (
    <div data-marked={quotes.join()}>
      PDF, страница {page} {url}
    </div>
  ),
}));

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const A16 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";
const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";

// an editor left with a text in it sends it: nothing of it goes into the next test
afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
  rememberTarget(null);
  window.localStorage.clear();
});

/** The service has the record with something changed. */
const serve = (record: object, changed: Record<string, unknown>) =>
  server.use(http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...record, ...changed })));
const place = (name: string) => screen.findByRole("complementary", { name });
/** The line of a typed text over a record that is another by now. */
const anotherEdit = async () => (await screen.findByText(/^Есть правка/)).closest(".sessline") as HTMLElement;
const JOIN = { name: "Объединить…" };

test("запись: название, серая строка, значение, текст, цитата с источником, свойства, связи", async () => {
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  const heading = await screen.findByRole("heading", { level: 1 });
  expect(heading.textContent).toBe("Погрешность влажности В-2: ±2\u00a0%");
  const line = document.querySelector(".rec__meta") as HTMLElement;
  expect(line).toHaveTextContent("Области/Приборы / Датчик влажности В-2");
  expect(within(line).getByRole("link", { name: "Датчик влажности В-2" })).toHaveAttribute(
    "href",
    expect.stringContaining("000000000003"),
  );
  expect(document.querySelector(".rec__value")).toHaveTextContent(/^±2 % ?в диапазоне 10…90 %$/);
  expect(document.querySelector(".rec__quote")).toHaveTextContent(
    "Погрешность ±2 % в диапазоне от 10 до 90 %",
  );
  expect(screen.getByRole("button", { name: "Руководство_МС-1.pdf, стр. 12" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "#метрология" })).toBeInTheDocument();
  // the relation is said once over its rows
  const links = (await screen.findByText("Связано с")).closest(".facts__row") as HTMLElement;
  expect(
    within(links)
      .getAllByRole("link")
      .map((a) => a.textContent),
  ).toEqual(["В-2 завышает влажность при обмерзании", "Нужен ли обогрев В-2 зимой?", "Точка росы"]);
  await waitFor(() => expect(document.querySelector(".prose .katex-display")).not.toBeNull());
  // no part has a name over it, and nothing of what a person does not need: kinds, checks, codes of the base
  expect(screen.queryByText("Свойства")).toBeNull();
  const said = document.querySelector("article")?.textContent ?? "";
  expect(said).not.toMatch(
    /entity_class|primary|sha256:|obj:|atm:|\bAI\b|ветк|[Чч]ерновик|Ждёт решения|Проверен/,
  );
});

test.each([
  [{ writer: "model:keeper", role: "researcher", observed_model: "Astra 6.3", effort: "high" }, "Каталист"],
  [{ writer: "model:claude-code" }, "Claude Code"],
  [{ writer: "person:ann", person: { uid: A3.slice(4), name: "Анна Белова" } }, "Анна Белова"],
  // nobody knows who wrote it: the one who brought it in is not named instead
  [{ writer: null }, undefined],
])("серая строка называет, кто написал: %j", async (credit, writer) => {
  serve(views[A3], { agent: "person:importer", credit });
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  await screen.findByRole("heading", { level: 1 });
  const said = document.querySelector(".meta__said") as HTMLElement;
  expect(said).toHaveTextContent(writer ? new RegExp(`^${writer}5 нояб`) : /^5 нояб/);
  expect(said).not.toHaveTextContent(/importer/);
});

test("без имени источника видны имя файла или «Документ», в том числе рядом с записью", async () => {
  const [source] = views[A3].sources;
  const other = { object: "obj:missing", object_version: 1, selectors: [], verdict: null };
  const missing = { id: "obj:missing", kind: "file", versions: [] };
  serve(views[A3], { sources: [{ ...source, object_name: undefined }, other] });
  server.use(http.get("/api/v1/objects/missing", () => HttpResponse.json(missing)));
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  const name = "Руководство_МС-1.pdf";
  const file = await screen.findByRole("button", { name: `${name}, стр. 12` });
  expect(screen.getByRole("button", { name: "Документ" })).toBeVisible();
  expect(document.querySelector(".rec__sources")).not.toHaveTextContent(/obj:|0193b7c2/);
  await userEvent.click(file);
  expect(await within(await place("Источник")).findByRole("link", { name })).toBeVisible();
});

test("источник открывается рядом, вложение — в закреплённой версии; закрытие возвращает фокус", async () => {
  const user = userEvent.setup();
  serve(views[A3], {
    attachments: [
      {
        object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a1",
        object_version: 3,
        digest: `sha256:${"a".repeat(64)}`,
        label: "Схема щита.pdf",
        media_type: "application/pdf",
      },
    ],
  });
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  const line = await screen.findByRole("button", { name: "Руководство_МС-1.pdf, стр. 12" });
  await user.click(line);
  const beside = await place("Источник");
  expect(await within(beside).findByText(/PDF, страница 2 .*\/versions\/2\/content$/)).toBeInTheDocument();
  expect(within(beside).getByRole("link", { name: "Руководство_МС-1.pdf" })).toHaveAttribute(
    "href",
    expect.stringContaining("/object/"),
  );
  // one place: the file stands instead of the page
  await user.click(screen.getByRole("button", { name: "Схема щита.pdf" }));
  const file = await place("Источник");
  expect(
    await within(file).findByText(/PDF, страница 1 .*\/versions\/3\/content\?now=1$/),
  ).toBeInTheDocument();
  expect(within(file).getByRole("link", { name: "Схема щита.pdf" })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/object\/0193b7c2-5e1a-7d40-9f2e-0000000000a1$/),
  );
  expect(screen.getAllByRole("complementary")).toHaveLength(1);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  await waitFor(() => expect(screen.getByRole("button", { name: "Схема щита.pdf" })).toHaveFocus());
});

test("без отметки на открытой странице заменить цитату нельзя", async () => {
  const [source] = views[A3].sources;
  const text = { ...source, verdict: "fuzzy", anchor: "Слова из другого файла" };
  serve(views[A3], { review_state: "none", sources: [text] });
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  await userEvent.click(await screen.findByRole("button", { name: "Цитата не совпадает" }));
  expect(await screen.findByText(/^PDF, страница/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Взять эту цитату" })).toBeNull();
});

test.each(["page", "sheet"])("«Взять эту цитату» меняет слова и место, с отменой (%s)", async (kind) => {
  const user = userEvent.setup();
  const sheet = kind === "sheet";
  const near = sheet ? "97 87" : "Погрешность ±2 % при влажности от 10 до 90 %";
  const [source] = views[A3].sources;
  const book = objects["0193b7c2-5e1a-7d40-9f2e-0000000000a2"];
  const file = sheet
    ? {
        object: book.id,
        object_name: "Замеры.xlsx",
        media_type: book.media_type,
        selectors: [
          { type: "sheet", value: "Т-1" },
          { type: "range", value: "B4:C4" },
        ],
      }
    : { object_name: "Прибор.txt", media_type: "text/plain" };
  const payload = views[A3].payload;
  serve(views[A3], {
    review_state: "none",
    payload: { ...payload, sources: [{ ...payload.sources[0], ...file }] },
    sources: [{ ...source, ...file, verdict: "fuzzy", page: sheet ? 2 : 5, anchor: near }],
  });
  server.use(
    http.get("/api/v1/objects/:id/versions/:n/text", ({ request }) => {
      const page = new URL(request.url).searchParams.get("page");
      return HttpResponse.json({ pages: page === "5" ? [near] : [] });
    }),
  );
  const sent: { sources?: { quote?: string; selectors?: unknown[] }[] }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: { payload: (typeof sent)[number] }[] };
      sent.push(...proposals.map((x) => x.payload));
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [{ ref: A3, record_id: A3.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  await renderWithApp(
    <>
      <RecordPage recordRef={A3} />
      <UndoToasts />
    </>,
    `/atom/${A3}`,
  );
  await user.click(await screen.findByRole("button", { name: "Цитата не совпадает" }));
  const take = await screen.findByRole("button", { name: "Взять эту цитату" });
  const mark = () => document.querySelector(sheet ? "td[data-cited]" : ".textfrag mark");
  expect(mark()).toHaveTextContent(sheet ? "97" : near);
  expect(take.closest(".srcpage")?.querySelector("blockquote")).toBeNull();
  await user.click(take);
  const quote = () => document.querySelector(".rec__quote");
  expect(quote()).toHaveTextContent(near);
  const name = sheet ? "Замеры.xlsx, лист В-2" : "Прибор.txt, стр. 5";
  expect(screen.getByRole("button", { name })).toBeVisible();
  await waitFor(() => expect(mark()).toHaveTextContent(sheet ? "97" : near));
  expect(screen.queryByRole("button", { name: "Цитата не совпадает" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Взять эту цитату" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(quote()).toHaveTextContent("Погрешность ±2 % в диапазоне от 10 до 90 %");
  const before = sheet ? "Замеры.xlsx, лист Т-1, B4:C4" : "Прибор.txt, стр. 12";
  expect(screen.getByRole("button", { name: before })).toBeVisible();
  expect(sent).toEqual([]);
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  act(flushAll);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.sources?.map((x) => x.quote)).toEqual([near]);
  const place = sheet ? { type: "sheet", value: "В-2" } : { type: "page", value: "5" };
  expect(sent[0]?.sources?.[0]?.selectors).toEqual([place]);
});

/** The window of the questions and the page it leads to, as the router shows them. */
function QuestionThenRecord() {
  const { pathname } = useLocation();
  return pathname === "/documents" ? (
    <DocumentQuestions kind="changed" close={() => {}} />
  ) : (
    <RecordPage recordRef={A3} />
  );
}

test("a quote brought from Documents needs no further typing before Done", async () => {
  const user = userEvent.setup();
  const view = views[A3];
  const quote = "Паспорт 190";
  const anchor = "Паспорт 191";
  const [first] = view.payload.sources;
  if (!first) throw new Error("Missing source");
  const payload = { ...view.payload, sources: [{ ...first, quote }] };
  const record = { ...view, payload, sources: view.sources.map((s) => ({ ...s, quote })) };
  const item = {
    id: A3.slice(4),
    ref: A3,
    label: "Паспорт",
    reason: "source_changed",
    state: "queued",
    created_at: view.recorded_at,
  };
  const counts = { total: 1, person: 1, model: 0 };
  const facets = { docs: [], about: [] };
  const changed = { position: 0, object: first.object, quote, anchor, version: 3, page: 2, digest: null };
  const sent: unknown[] = [];
  serve(record, {});
  server.use(
    http.get("/api/v1/review/queue", () =>
      HttpResponse.json({ items: [item], next_cursor: null, counts, facets }),
    ),
    http.get("/api/v1/review/items/:id", () =>
      HttpResponse.json({ item, record, changed_quotes: [changed] }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({
        records: [{ ref: A3, record_id: A3.slice(4) }],
        complete: true,
        changeset_id: item.id,
        queued: [],
        report: {},
      });
    }),
  );
  await renderWithApp(<QuestionThenRecord />, "/documents");
  await user.click(await screen.findByRole("button", { name: "Исправить по файлу" }));
  await screen.findByRole("textbox", { name: "Название" });
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(noEditor);
  act(flushAll);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    proposals: [{ payload: { sources: [{ quote: anchor, object_version: 3 }] } }],
  });
});

test("«В документе другое»: the words of the document under the mark, a press shows them on its page", async () => {
  const user = userEvent.setup();
  const said = "Погрешность ±3 % в диапазоне от 10 до 90 %";
  const [source] = views[A3].sources;
  serve(views[A3], { sources: [{ ...source, refuted: said }] });
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  const line = await screen.findByRole("button", { name: "В документе другое" });
  expect(line.closest(".rec__source")).toHaveTextContent(source?.quote ?? "");
  expect(within(line.parentElement as HTMLElement).getByRole("tooltip")).toHaveTextContent(`«${said}»`);
  const marked = async () => {
    const beside = await place("Источник");
    return (await within(beside).findByText(/^PDF, страница/)).dataset.marked;
  };
  await user.click(screen.getByRole("button", { name: "Руководство_МС-1.pdf, стр. 12" }));
  expect(await marked()).toBe(source?.quote);
  // the same page is drawn anew for the other words
  await user.click(line);
  await waitFor(async () => expect(await marked()).toBe(said));
});

test("[[ссылка]] в теле ведёт на запись из связей", async () => {
  const { router } = await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  // the names are asked by a request of their own and the text is drawn again: a press that came too early is repeated
  await waitFor(() => {
    const link = document.querySelector<HTMLAnchorElement>(".prose a.wiki");
    expect(link).toHaveTextContent("Нужен ли обогрев В-2 зимой?");
    fireEvent.click(link as HTMLAnchorElement);
    expect(decodeURIComponent(router.state.location.pathname)).toMatch(/^\/atom\/atm:.*18$/);
  });
});

test("«⋯»: «Сведения» с кристаллом и без основания «слово автора», из них «Исходник»", async () => {
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Сведения" }));
  const details = await place("Сведения");
  const row = async (name: string) =>
    (await within(details).findByText(name, { selector: "dt" })).nextElementSibling;
  expect(await row("Кристалл")).toHaveTextContent("Основной");
  expect(within(details).queryByText("Основание")).toBeNull();
  await user.click(within(details).getByRole("button", { name: "Исходник" }));
  const text = (await place("Исходник")).querySelector("pre");
  expect(text).toHaveTextContent("kind: note");
  expect(text).toHaveTextContent("Хомуты — **верхний и средний**.");
});

test("«⋯» без строк, которые ничего не сделают; «Убрать запись» и «Вернуть» видны в серой строке", async () => {
  const user = userEvent.setup();
  db.session.local = true; // the service lets only the person of this computer put a record away
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await screen.findByRole("menuitem", { name: "Сведения" });
  const rows = () => screen.getAllByRole("menuitem").map((x) => x.textContent);
  expect(rows()).toEqual([
    "На карте",
    "Похожие",
    "Сведения",
    "Перепроверить",
    "Сказать правку",
    "Скопировать ссылку",
    "Убрать запись",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "Убрать запись" }));
  expect(await screen.findByText("Убрана сегодня")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Править" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByRole("button", { name: "Править" })).toBeInTheDocument();
  expect(screen.queryByText("Убрана сегодня")).toBeNull();
});

test.each(["list", "link"])("a failed page keeps the title from the %s", async (from) => {
  let fail = () => {};
  const wait = new Promise<void>((resolve) => {
    fail = resolve;
  });
  server.use(
    http.get(
      "/api/v1/records/:ref",
      async () => {
        await wait;
        return HttpResponse.error();
      },
      { once: true },
    ),
  );
  const { client } = await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  const row = { ref: N1, label: "Заметка" };
  if (from === "link") client.setQueryData(["links", "previous"], [{ other: row }]);
  else client.setQueryData(["records", null, "pages"], { pages: [{ items: [row] }] });
  fail();
  await screen.findByText("Не удалось прочитать");
  expect(screen.getByRole("heading", { name: "Заметка" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await screen.findByRole("button", { name: "Править" });
});

test("a failed record never takes the title of the page replaced in its tab", async () => {
  const path = `/atom/${N1}`;
  const history = createMemoryHistory({ initialEntries: [path] });
  tabs.replace(`/ui/atom/${A3}`);
  tabs.tell(pageOf(tabs.front()).state.__TSR_key, "Мачта");
  tabs.replace(`/ui${path}`, history.location.state);
  server.use(http.get("/api/v1/records/:ref", () => HttpResponse.error()));
  try {
    await renderWithApp(<RecordPage recordRef={N1} />, path, history);
    await screen.findByText("Не удалось прочитать");
    expect(screen.queryByRole("heading", { name: "Мачта" })).toBeNull();
  } finally {
    tabs.forget();
  }
});

test("a reader cannot send a version even if an old permission still says yes", async () => {
  Object.assign(versionsMock, { state: "mine_newer", role: "reader" });
  const versions = recordVersions(A3);
  if (!versions?.other) throw new Error("Missing version fixture");
  versions.can.send = true;
  versions.held = [versions.other.crystal.id];
  serve(views[A3], { versions });
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  await userEvent.click(await screen.findByRole("button", { name: "Ещё" }));
  await screen.findByRole("menuitem", { name: "Сведения" });
  expect(screen.queryByRole("menuitem", { name: "Отправить копию в" })).toBeNull();
});

test("отметку «Не дубликаты» снимают в «Похожих» и у записи без связей", async () => {
  const user = userEvent.setup();
  const other = { ref: A3, label: "Предел температуры для Т-1" };
  const mark = { id: "mark-1", other, reason: "разные датчики", agent: "model:test", by_person: false };
  const withdrawn: unknown[] = [];
  serve(views[N1], { about: [], distinct: [mark] });
  server.use(
    http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])),
    http.get("/api/v1/similar", () => HttpResponse.json({ ...similar, candidate_count: 0, items: [] })),
    http.post("/api/v1/duplicates/distinct/:id/withdraw", ({ params }) => {
      withdrawn.push(params.id);
      serve(views[N1], { about: [] });
      return HttpResponse.json({ id: "mark-1", a: N1, b: A3 });
    }),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Похожие" }));
  const marks = within(await screen.findByRole("list", { name: "Не дубликаты" }));
  expect(marks.getByRole("link")).toHaveTextContent("разные датчики");
  expect(screen.queryByText("Похожих нет")).toBeNull();
  await user.click(marks.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(screen.queryByRole("list", { name: "Не дубликаты" })).toBeNull());
  expect(withdrawn).toEqual(["mark-1"]);
});

test("открытый вопрос: «Ответить» начинает решение, кристалл не выбирается; ответ есть — кнопки нет", async () => {
  const user = userEvent.setup();
  serve(views[N1], { payload: { kind: "question", label: { ru: "Какой хомут взять?" } } });
  const { router } = await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  // without a text the page offers one in its place
  expect(await screen.findByRole("button", { name: "Добавить текст" })).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Ответить" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
  expect(router.state.location.search).toEqual({ kind: "decision", answers: N1 });
  cleanup();
  const other = { ref: A16, label: "Берём хомут 60 мм", kind: "decision" };
  const link = { id: "ln-9", rel: "answers", direction: "in", other, note: null, confidence: null };
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([link])));
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  expect(await screen.findByRole("link", { name: /Берём хомут 60\sмм/ })).toBeInTheDocument();
  expect(screen.getByText("Ответ")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ответить" })).toBeNull();
});

test("чтение и правка берут оформление вида", async () => {
  const style = { font: "mono", size: "small", width: "wide" };
  const expected = ["mono", "small", "wide"];
  const ref = "atm:after_wind"; // адрес по ключу, служба возвращает постоянную ссылку
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[N1], crystal: { id: MAIN_CRYSTAL, name: "Основной" } }),
    ),
    http.get("/api/v1/templates", ({ request }) => {
      const here = new URL(request.url).searchParams.get("crystal") === MAIN_CRYSTAL;
      return HttpResponse.json(templates.map((x) => (here && x.code === "note" ? { ...x, style } : x)));
    }),
  );
  const attributes = (selector: string) => {
    const text = document.querySelector(selector);
    return ["font", "size", "width"].map((key) => text?.getAttribute(`data-${key}`));
  };
  await renderWithApp(<RecordPage recordRef={ref} />, `/atom/${ref}`);
  await waitFor(() => expect(attributes(".rec__text > .prose[data-body]")).toEqual(expected));
  await userEvent.click(await screen.findByRole("button", { name: "Править" }));
  await waitFor(() => expect(attributes(".bodyedit .cm--edit")).toEqual(expected));
});

test("тот, кто только читает, ради вида текста описания видов не запрашивает", async () => {
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, can_write: false })),
    http.get("/api/v1/templates", ({ request }) => {
      asked.push(request.url);
      return HttpResponse.json(templates);
    }),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await waitFor(() => expect(document.querySelector(".rec__text > .prose")).not.toBeNull());
  expect(asked).toEqual([]);
});

test("страницу со скриптами открывает только страница, которую дала служба этого компьютера", async () => {
  const brands = [{ brand: "Chromium", version: "152" }];
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: { mobile: false, brands } });
  const { payload } = views[A3];
  serve(views[A3], { payload: { ...payload, body: { ru: runBlock(SAG) } } });
  const own = (run_port: number | null) =>
    server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, run_port })));
  try {
    own(Number(window.location.port));
    const { unmount } = await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
    expect(await screen.findByRole("button", { name: "Запустить" })).toBeVisible();
    unmount();
    own(null);
    await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
    await waitFor(() => expect(document.querySelector(".prose pre")).toHaveTextContent("Прогиб каната"));
    expect(screen.queryByRole("button", { name: "Запустить" })).toBeNull();
  } finally {
    Reflect.deleteProperty(navigator, "userAgentData");
  }
});

test("нет записи — 404 словами", async () => {
  await renderWithApp(<RecordPage recordRef="atm:нет" />, "/atom/atm:нет");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не найдено.");
});

test("источник — диапазон листа: рядом таблица с процитированными ячейками", async () => {
  const user = userEvent.setup();
  // the cited version is here: the sample's own is replaced by a newer one, and then the place says so instead
  const book = objects["0193b7c2-5e1a-7d40-9f2e-0000000000a2"];
  const versions = book.versions.map((v) => ({ ...v, state: "copy" }));
  server.use(http.get(`/api/v1/objects/${book.id}`, () => HttpResponse.json({ ...book, versions })));
  await renderWithApp(<RecordPage recordRef={A16} />, `/atom/${A16}`);
  await user.click(await screen.findByRole("button", { name: "Наблюдения_ноябрь.xlsx, лист В-2, B4:C9" }));
  const beside = await place("Источник");
  expect(await within(beside).findByRole("tab", { name: "В-2" })).toBeInTheDocument();
  expect(within(beside).queryByText(/превью нет/)).not.toBeInTheDocument();
});

test("on the page of a team server a document shows its bibliography, and asks nothing that is off there", async () => {
  const record = views[A3];
  let asked = false;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false, role: "member" })),
    http.get("*/api/v1/documents/:what", () => {
      asked = true;
      return problem(403, "off_in_team");
    }),
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...record,
        sources: [],
        payload: {
          kind: "document",
          label: { ru: "Отчёт об испытаниях" },
          bib: { type: "report", publisher: "Наука" },
        },
      }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Отчёт об испытаниях" })).toBeInTheDocument();
  expect(await screen.findByText("Наука")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  expect(asked).toBe(false);
});

test("a save refused for a stale revision stays on the page, with a way to join it", async () => {
  const user = userEvent.setup();
  const note = views[N1];
  let saved = false;
  server.use(
    http.get("/api/v1/records/:ref", ({ request }) =>
      HttpResponse.json(
        saved && !new URL(request.url).searchParams.has("revision")
          ? {
              ...note,
              revision: 2,
              payload: { ...note.payload, label: { ru: "Крепление мачты после бури" } },
            }
          : note,
      ),
    ),
    http.post("/api/v1/submit", () => {
      saved = true;
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Rejected by the check",
          status: 422,
          code: "check_rejected",
          detail: "stale",
          issues: [{ code: "revision_stale", severity: "violation", message: "stale", ref: "@a", path: "" }],
        },
        { status: 422, headers: { "Content-Type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  const title = await screen.findByRole("textbox", { name: "Название" });
  await user.clear(title);
  await user.type(title, "Крепление мачты после ливня");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  flushAll();
  expect(within(await anotherEdit()).getByRole("button", JOIN)).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Крепление мачты после ливня");
  expect(loadDraft(DRAFT)?.label).toBe("Крепление мачты после ливня");
});

const REV1 = "0193b7c2-5e1a-7d40-9f2e-0000000f0001";
const REV2 = "0193b7c2-5e1a-7d40-9f2e-0000000f0002";
const REV3 = "0193b7c2-5e1a-7d40-9f2e-0000000f0003";
const THEIRS = "Хомуты заменены.";
const PLACE = {
  id: "label.ru",
  field: "label",
  slot: "ru",
  name: null,
  lang: "ru",
  part: null,
  own_text: true,
  base: "Проверить крепление мачты после ветра",
  mine: "Крепление мачты после ливня",
  other: "Крепление мачты после бури",
  both_allowed: true,
};

/** The title is changed in the open editor, another writes revision 2 with a new body, «Готово» is pressed.
 * places, head: what the preview of the merge answers, until the choices come; theirs: what else the other one
 * changed. */
async function saveBesideAnother({
  places = [],
  head = REV2,
  theirs = {},
}: {
  places?: unknown[];
  head?: string;
  theirs?: Record<string, unknown>;
} = {}) {
  const user = userEvent.setup();
  const note = { ...views[N1], revision_id: REV1 };
  const body = { ru: THEIRS };
  const other = { ...note, revision: 2, revision_id: REV2, payload: { ...note.payload, body, ...theirs } };
  const seen = { user, moved: false, previews: [] as unknown[], sent: [] as unknown[] };
  server.use(
    http.get("/api/v1/records/:ref", ({ request }) => {
      const first = new URL(request.url).searchParams.get("revision") === "1";
      return HttpResponse.json(seen.moved && !first ? other : note);
    }),
    http.post("/api/v1/records/:ref/versions/draft/preview", async ({ request }) => {
      const asked = (await request.json()) as { payload: Record<string, unknown>; choices?: unknown[] };
      seen.previews.push(asked);
      const open = asked.choices?.length ? [] : places;
      return HttpResponse.json({
        base: null,
        digest: "sha256:draft",
        heads: { mine: REV1, other: head },
        joined: 1,
        places: open,
        result: {
          payload: { ...asked.payload, body },
          changes: [],
          digest: "sha256:joined",
          open: open.length,
        },
        status: "draft",
        exposes: { chats: [], catalyst: false },
      });
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: { base_revision?: number }[] };
      seen.sent.push(proposals[0]);
      if (proposals[0]?.base_revision === 2)
        return HttpResponse.json({
          changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
          complete: true,
          records: [{ ref: N1, record_id: N1.slice(4) }],
          queued: [],
          report: {},
        });
      const issue = { code: "revision_stale", severity: "violation", message: "stale", ref: "@a", path: "" };
      return HttpResponse.json(
        { type: "about:blank", title: "stale", status: 422, code: "check_rejected", issues: [issue] },
        { status: 422, headers: { "Content-Type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  const title = await screen.findByRole("textbox", { name: "Название" });
  await user.clear(title);
  await user.type(title, PLACE.mine);
  seen.moved = true;
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
  flushAll(); // past the time to undo
  return seen;
}
test("«Готово» joins changes that do not clash in the same press (spec-27 live-5)", async () => {
  const seen = await saveBesideAnother();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.previews).toEqual([
    expect.objectContaining({
      base_revision: REV1,
      payload: expect.objectContaining({ label: { ru: PLACE.mine } }),
    }),
  ]);
  // over the revision it was joined with, and with what the other person wrote
  expect(seen.sent[0]).toMatchObject({
    base_revision: 2,
    payload: { label: { ru: PLACE.mine }, body: { ru: THEIRS } },
  });
  expect(screen.queryByText(/^Есть правка/)).toBeNull();
});

test("a disputed place is not sent: «Объединить…» lays both texts out, and the chosen one is saved", async () => {
  const seen = await saveBesideAnother({ places: [PLACE] });
  const { user } = seen;
  const line = await anotherEdit();
  expect(seen.sent).toEqual([]);
  await user.click(within(line).getByRole("button", JOIN));
  const mine = await screen.findByRole("radio", { name: /^Моё\. .*ливня/ });
  expect(screen.getByRole("radio", { name: /после бури/ })).toBeInTheDocument();
  // «Отмена» loses neither the text nor what was chosen
  await user.click(mine);
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(PLACE.mine);
  await user.click(within(await anotherEdit()).getByRole("button", JOIN));
  expect(await screen.findByRole("radio", { name: /^Моё/ })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  // the page is back at once, with the joined text on it
  await screen.findByRole("button", { name: "Править" });
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(PLACE.mine);
  expect(await screen.findByText(THEIRS)).toBeInTheDocument();
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.previews.at(-1)).toMatchObject({ choices: [{ id: PLACE.id, take: "mine" }] });
  expect(seen.sent[0]).toMatchObject({
    base_revision: 2,
    payload: { label: { ru: PLACE.mine }, body: { ru: THEIRS } },
  });
});

test("«Готово» checks the revision when the record moves again (spec-27 live-5)", async () => {
  const seen = await saveBesideAnother({ head: REV3 });
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]).toMatchObject({ base_revision: 1 }); // refused as stale: nothing is written over
  expect(await anotherEdit()).toBeInTheDocument();
});

test("«Готово» after another hid the record does not overwrite that part (spec-27 live-5)", async () => {
  const seen = await saveBesideAnother({ theirs: { scope: { visibility: "private" } } });
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]).toMatchObject({ base_revision: 1 });
  expect(await anotherEdit()).toBeInTheDocument();
});

/** The title is changed and saved, and the pencil is pressed again once the first save went out: the second text is
 * begun from it. The service keeps the revisions; previews and sent: what it was asked. */
async function editTwice(second: string) {
  const user = userEvent.setup();
  const ids = [REV1, REV2, REV3];
  const revisions: Record<string, unknown>[] = [views[N1].payload];
  const seen = { revisions, previews: [] as unknown[], sent: [] as { base_revision?: number }[] };
  const now = () => {
    const n = revisions.length;
    return { ...views[N1], revision: n, revision_id: ids[n - 1], payload: revisions[n - 1] };
  };
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json(now())),
    http.post("/api/v1/records/:ref/versions/draft/preview", async ({ request }) => {
      const asked = (await request.json()) as { payload: Record<string, unknown> };
      seen.previews.push(asked);
      return HttpResponse.json({
        base: null,
        digest: "sha256:draft",
        heads: { mine: REV2, other: now().revision_id },
        joined: 1,
        places: [],
        result: { payload: asked.payload, changes: [], digest: "sha256:joined", open: 0 },
        status: "draft",
        exposes: { chats: [], catalyst: false },
      });
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as {
        proposals: { base_revision?: number; payload: Record<string, unknown> }[];
      };
      const [sent] = proposals;
      if (sent) {
        seen.sent.push(sent);
        revisions.push(sent.payload);
      }
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [{ ref: N1, record_id: N1.slice(4), revision_id: now().revision_id }],
        queued: [],
        report: {},
      });
    }),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  const write = async (text: string) => {
    await user.click(await screen.findByRole("button", { name: "Править" }));
    const title = await screen.findByRole("textbox", { name: "Название" });
    await user.clear(title);
    await user.type(title, text);
  };
  await write("Крепление мачты с опечаткай");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
  expect(seen.sent).toEqual([]);
  flushAll(); // past the time to undo
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  await write(second);
  expect(seen.sent).toHaveLength(1);
  return { ...seen, press: () => user.click(screen.getByRole("button", { name: "Готово" })) };
}

test("a second edit begun from one's own save goes over it, joined with nothing (read-20 live-0)", async () => {
  const seen = await editTwice("Крепление мачты");
  await seen.press();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(2));
  expect(seen.sent.map((x) => x.base_revision)).toEqual([1, 2]);
  expect(seen.sent[1]).toMatchObject({ payload: { label: { ru: "Крепление мачты" } } });
  expect(seen.previews).toEqual([]);
});

test("another's save after one's own is joined from one's own (read-20 live-0)", async () => {
  const seen = await editTwice("Крепление мачты");
  // one's own save is no news in the open editor
  expect(screen.queryByText(/^Есть правк/)).toBeNull();
  seen.revisions.push({ ...seen.revisions[1], body: { ru: THEIRS } });
  await seen.press();
  await waitFor(() => expect(seen.previews).toHaveLength(1));
  expect(seen.previews[0]).toMatchObject({ base_revision: REV2 });
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(2));
  expect(seen.sent[1]).toMatchObject({ base_revision: 3 });
});

test("the pencil after a refused save opens the refused text, and what is typed there is kept (read-21 live-1)", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...views[N1], revision_id: REV1 })),
    http.post("/api/v1/submit", () => problem(500, "the service is ill")),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  const pencil = () => screen.getByRole("button", { name: "Править" });
  const title = () => screen.findByRole("textbox", { name: "Название" });
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.clear(await title());
  await user.type(await title(), "Крепление мачты");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
  flushAll();
  await screen.findByText(/^Не записалось/);
  await user.click(pencil());
  expect(await title()).toHaveValue("Крепление мачты");
  await user.type(await title(), " и отвес");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull());
  await user.click(pencil());
  expect(await title()).toHaveValue("Крепление мачты и отвес");
});

/** N1 in the editor with a new title, not written yet. */
async function typeTitle(text: string, user = userEvent.setup()) {
  await renderWithApp(
    <>
      <RecordPage recordRef={N1} />
      <UndoToasts />
    </>,
    `/atom/${N1}`,
  );
  await user.click(await screen.findByRole("button", { name: "Править" }));
  const title = () => screen.findByRole("textbox", { name: "Название" });
  await user.clear(await title());
  await user.type(await title(), text);
  return {
    user,
    title,
    pencil: () => user.click(screen.getByRole("button", { name: /^(Править|Готово)$/ })),
    write: () => user.click(screen.getByRole("button", { name: "Готово" })),
  };
}
const noEditor = () => expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull();
const written = (review_state: string) => ({
  changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
  complete: true,
  records: [{ ref: N1, record_id: N1.slice(4), revision_id: REV2, review_state }],
  queued: [],
  report: {},
});

test("the pencil right after the answer waits for the record read again (read-22 editor-0)", async () => {
  let read: () => void = () => {};
  const slow = new Promise<void>((done) => {
    read = done;
  });
  const saved: Record<string, unknown>[] = [];
  let asked = 0;
  server.use(
    http.get("/api/v1/records/:ref", async () => {
      if (!saved.length) return HttpResponse.json({ ...views[N1], revision_id: REV1 });
      asked += 1;
      await slow;
      return HttpResponse.json({ ...views[N1], revision: 2, revision_id: REV2, payload: saved[0] });
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: { payload: Record<string, unknown> }[] };
      saved.push(...proposals.map((x) => x.payload));
      return HttpResponse.json(written("none"));
    }),
  );
  const { pencil, title, write } = await typeTitle("Крепление мачты");
  await write();
  await waitFor(noEditor);
  flushAll();
  // answered, and the page still shows the text before it
  await waitFor(() => expect(asked).toBeGreaterThan(0));
  await pencil();
  noEditor();
  await act(async () => read());
  expect(await title()).toHaveValue("Крепление мачты");
});

test("the pencil within the time to undo goes on with the same text: one version comes of both", async () => {
  const sent: { payload: Record<string, unknown> }[] = [];
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...views[N1], revision_id: REV1 })),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: typeof sent };
      sent.push(...proposals);
      return HttpResponse.json(written("none"));
    }),
  );
  const { user, pencil, title, write } = await typeTitle("Крепление мачты");
  await write();
  await waitFor(noEditor);
  await pencil();
  expect(await title()).toHaveValue("Крепление мачты");
  expect(landing(N1.slice(4))).toBe(false); // nothing went out
  await user.type(await title(), " и отвес");
  await pencil();
  await waitFor(noEditor);
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.payload.label).toEqual({ ru: "Крепление мачты и отвес" });
});

test("the service is away: the text stays here, and the pencil opens it (read-22 editor-2)", async () => {
  let away = false;
  server.use(
    http.get("/api/v1/records/:ref", () =>
      away ? HttpResponse.error() : HttpResponse.json({ ...views[N1], revision_id: REV1 }),
    ),
    http.post("/api/v1/submit", () => HttpResponse.error()),
  );
  const { pencil, title, write } = await typeTitle("Крепление мачты");
  away = true;
  await write(); // its reading of the record fails too, and the record stays on the screen
  await waitFor(noEditor);
  flushAll();
  expect(await screen.findByText("Не записалось")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Крепление мачты");
  await pencil();
  expect(await title()).toHaveValue("Крепление мачты");
});

test("a save kept beside another's text opens no editor: the page says that it waits (read-22 editor-3)", async () => {
  let kept = false;
  let sent = false;
  let answer: () => void = () => {};
  const answered = new Promise<void>((done) => {
    answer = done;
  });
  const theirs = { ...views[N1].payload, label: { ru: "Мачта и растяжки" } };
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json(
        kept
          ? { ...views[N1], revision: 2, revision_id: REV2, payload: theirs }
          : { ...views[N1], revision_id: REV1 },
      ),
    ),
    http.post("/api/v1/submit", async () => {
      sent = true;
      await answered;
      kept = true;
      return HttpResponse.json(written("pending"));
    }),
  );
  const { pencil, title, write } = await typeTitle("Крепление мачты");
  await write();
  await waitFor(noEditor);
  flushAll();
  await waitFor(() => expect(sent).toBe(true));
  await pencil();
  await act(async () => answer());
  expect(await screen.findByRole("heading", { name: "Мачта и растяжки" })).toBeInTheDocument();
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  noEditor();
  await pencil();
  expect(await title()).toHaveValue("Мачта и растяжки");
});

test.each([
  ["no answer to the save: the text is in the editor again", false],
  ["it is written, and the record is not read again", true],
])("the pencil does not wait for ever (read-22 editor-1): %s", async (_name, answers) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const never = new Promise<never>(() => {});
  let sent = false;
  server.use(
    http.get("/api/v1/records/:ref", () =>
      sent ? never : HttpResponse.json({ ...views[N1], revision_id: REV1 }),
    ),
    http.post("/api/v1/submit", () => {
      sent = true;
      return answers ? HttpResponse.json(written("none")) : never;
    }),
  );
  const { pencil, title, write } = await typeTitle(
    "Крепление мачты",
    userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
  );
  await write();
  await waitFor(noEditor);
  flushAll();
  await waitFor(() => expect(sent).toBe(true));
  await pencil();
  noEditor();
  await act(() => vi.advanceTimersByTimeAsync(OPEN_MS));
  if (answers) {
    expect(await screen.findByText("Правка ещё записывается.")).toBeInTheDocument();
    noEditor();
  } else expect(await title()).toHaveValue("Крепление мачты");
  vi.useRealTimers();
});

test("a refused text left as it was is not sent again (read-22 editor-5)", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...views[N1], revision_id: REV1 })),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(await request.json());
      return problem(500, "the service is ill");
    }),
  );
  const { user, pencil, title, write } = await typeTitle("Крепление мачты");
  await write();
  await waitFor(noEditor);
  flushAll();
  await screen.findByText(/^Не записалось/);
  await pencil();
  expect(await title()).toHaveValue("Крепление мачты"); // refused, and nothing is typed after it
  await user.click(await title());
  await user.keyboard("{Escape}");
  await waitFor(noEditor);
  expect(await screen.findByText(/^Не записалось/)).toBeInTheDocument();
  expect(landing(N1.slice(4))).toBe(false);
  expect(sent).toHaveLength(1);
});

test("words in description are the text of the record, and a save puts them into the body", async () => {
  const words = "Отвес не больше двух градусов.";
  const old = { kind: "note", label: { ru: "Отвес мачты" }, description: { ru: words }, basis: "author" };
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[N1], revision_id: REV1, payload: old }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: { payload: Record<string, unknown> }[] };
      sent.push(...proposals.map((x) => x.payload));
      return HttpResponse.json(written("none"));
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await waitFor(() => expect(document.querySelector(".prose")).toHaveTextContent(words));
  expect(screen.queryByText("Суть")).toBeNull(); // the same words under another name
  await user.click(screen.getByRole("button", { name: "Править" }));
  await user.type(await screen.findByRole("textbox", { name: "Название" }), " М-2");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(noEditor);
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ body: { ru: words }, summary_plain: { ru: "Отвес мачты М-2" } });
  expect(sent[0]).not.toHaveProperty("description");
});

test("the chat is offered both texts of a record, each from the field it stands in", async () => {
  const payload = {
    kind: "note",
    label: { ru: "Отвес мачты" },
    body: { ru: "Замерили в июне." },
    description: { ru: "Считали по нормам." },
    basis: "author",
  };
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[N1], payload, crystal: { id: MAIN_CRYSTAL, name: "Основной" } }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  const offered = () =>
    visible(ownerKey(session.base, session.agent)).map((e) =>
      e.kind === "source" ? [e.source.field, e.source.quote] : [e.kind],
    );
  await waitFor(() =>
    expect(offered()).toEqual([
      ["body", "Замерили в июне."],
      ["description", "Считали по нормам."],
    ]),
  );
});

test("words selected in the text go with a question until the selection is dropped", async () => {
  const words = "Замерили в июне.";
  const payload = { kind: "note", label: { ru: "Отвес мачты" }, body: { ru: words }, basis: "author" };
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[N1], payload, crystal: { id: MAIN_CRYSTAL, name: "Основной" } }),
    ),
  );
  await renderWithApp(
    <>
      <RecordPage recordRef={N1} />
      <form className="chat-compose">
        <textarea aria-label="Ваш вопрос" />
      </form>
    </>,
    `/atom/${N1}`,
  );
  await screen.findByText(words, { selector: ".prose p" });
  const field = screen.getByRole("textbox", { name: "Ваш вопрос" });
  const offered = () =>
    visible(ownerKey(session.base, session.agent)).map((e) => e.kind === "source" && !e.passive);
  await waitFor(() => expect(offered()).toEqual([false]));
  const changed = (change: () => void) => {
    act(change);
    fireEvent(document, new Event("selectionchange"));
  };
  await waitFor(() => {
    changed(() =>
      document.getSelection()?.selectAllChildren(screen.getByText(words, { selector: ".prose p" })),
    );
    expect(offered()).toEqual([true]);
  });
  // a press into the field of the talk drops the selection of the page, and one asks about these very words
  changed(() => {
    field.focus();
    document.getSelection()?.removeAllRanges();
  });
  expect(offered()).toEqual([true]);
  changed(() => field.blur());
  await waitFor(() => expect(offered()).toEqual([false]));
});

test("a letter of another person in the open text selects nothing", async () => {
  const user = userEvent.setup();
  const payload = { ...views[N1].payload, body: { ru: "Хомуты и отвес" } };
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[N1], payload, crystal: { id: MAIN_CRYSTAL, name: "Основной" } }),
    ),
  );
  await renderWithApp(
    <>
      <RecordPage recordRef={N1} />
      <form className="chat-compose">
        <textarea aria-label="Ваш вопрос" />
      </form>
    </>,
    `/atom/${N1}`,
  );
  await user.click(await screen.findByRole("button", { name: "Править" }));
  const editor = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст записи" }));
  if (!editor) throw new Error("Missing editor");
  const field = screen.getByRole("textbox", { name: "Ваш вопрос" });
  const me = ownerKey(session.base, session.agent);
  const selected = () => selectedOf(me, 100);
  const select = () => act(() => editor.dispatch({ selection: { anchor: 0, head: 6 } }));
  // as the text of another comes in: the change says nothing of the selection
  const letter = (from: number) => act(() => editor.dispatch({ changes: { from, insert: "-" } }));
  act(() => field.focus());
  select();
  letter(editor.state.doc.length);
  expect(selected()).toBe("Хомуты");
  // the words have gone with a question
  act(() => spendSelected(me));
  letter(editor.state.doc.length);
  expect(selected()).toBeUndefined();
  letter(3);
  expect(selected()).toBeUndefined();
  select();
  expect(selected()).toBe("Хом-ут");
  // the selection is dropped outside of the talk
  act(() => field.blur());
  fireEvent(document, new Event("selectionchange"));
  await waitFor(() => expect(selected()).toBeUndefined());
  letter(editor.state.doc.length);
  expect(selected()).toBeUndefined();
});

const DRAFT = draftKey("edit", N1);

/** The window was closed after «Готово»: the draft of revision 1 is still in the browser, and the record is of
 * revision 2 with the text sent, the title as its summary and the #tag of the text. The pencil is pressed. */
async function leftBehind(changed: Partial<Draft> = {}) {
  const was = views[N1].payload;
  const label = "Крепление мачты";
  const body = "Хомуты затянуты #буря";
  const now = {
    ...was,
    label: { ru: label },
    summary_plain: { ru: label },
    body: { ru: body },
    tags: ["буря"],
  };
  server.use(
    http.get("/api/v1/records/:ref", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("revision") === "1"
          ? views[N1]
          : { ...views[N1], revision: 2, payload: now },
      ),
    ),
  );
  const note = (templates as Template[]).find((x) => x.code === "note");
  const typed = { ...fromPayload(was, note, "atom"), revision: 1, label, summary: "", body, ...changed };
  saveDraft(DRAFT, typed);
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
}

test("a draft the record already says all of is not kept: the editor opens on the record", async () => {
  await leftBehind();
  expect(await screen.findByRole("textbox", { name: "Название" })).toHaveValue("Крепление мачты");
  expect(loadDraft(DRAFT)).toBeNull();
});

const MORE: Partial<Draft>[] = [{ label: "Крепление мачты 2" }, { links: { answers: [A16] } }];
test.each(MORE)("a draft that says more than the record goes on over its revision: %j", async (more) => {
  await leftBehind(more);
  const title = await screen.findByRole("textbox", { name: "Название" });
  expect(title).toHaveValue(more.label ?? "Крепление мачты");
  expect(loadDraft(DRAFT)).toMatchObject({ ...more, revision: 1 });
});

/** N1 is a record of a cloud crystal whose server offers «Писать вместе», and Борис edits it; copy: a text left here.
 * Returns the messages of this page to the server. */
function cloudNote(copy: Record<string, unknown> | null) {
  connectTeam();
  const record = N1.slice(4);
  const crystal = { id: TEAM, name: TEAM_NAME };
  const posted: Record<string, unknown>[] = [];
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...views[N1], crystal, revision_id: REV1 })),
    http.get("/api/v1/live/drafts/:ref", () => (copy ? HttpResponse.json(copy) : problem(404, "нет"))),
    http.post("/api/v1/live", async ({ request }) => {
      const message = (await request.json()) as Record<string, unknown>;
      posted.push(message);
      return message.type === "room.resume"
        ? HttpResponse.json({ room: "R" })
        : new HttpResponse(null, { status: 204 });
    }),
  );
  const hello = {
    crystal: TEAM,
    live: true,
    open: true,
    you: { uid: "me", name: "Анна" },
    editing: [{ record, people: [{ uid: "b", name: "Борис", since: "2026-12-27T14:05:00Z" }] }],
    features: ["together"],
  };
  const stream = liveStream as unknown as { handle: (event: string, data: string) => void };
  act(() => stream.handle("hello", JSON.stringify(hello)));
  return posted;
}

test("a shared text left here is read on the page, and the pencil goes back into its room (spec-27 live-1)", async () => {
  const user = userEvent.setup();
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "Хомуты и отвес");
  const posted = cloudNote({
    ref: N1.slice(4),
    room: "R",
    key: "K",
    origin: "O",
    base: { id: REV1, n: 1 },
    payload: { ...views[N1].payload, body: { ru: "Хомуты и отвес" } },
    state: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc))),
    slot: "ru",
    dirty: false,
  });
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  expect(await screen.findByText("Хомуты и отвес")).toBeInTheDocument();
  const held = await screen.findByText("Правки видны только вам");
  const line = held.closest(".sessline") as HTMLElement;
  expect(within(line).getByRole("button", { name: "Отправить" })).toBeInTheDocument();
  expect(posted).toEqual([]); // nothing goes out before the press
  await user.click(screen.getByRole("button", { name: "Править" }));
  expect(await screen.findByRole("textbox", { name: "Текст записи" })).toHaveTextContent("Хомуты и отвес");
  const resumed = expect.objectContaining({ crystal: TEAM, type: "room.resume", key: "K" });
  await waitFor(() => expect(posted).toContainEqual(resumed));
});

/** N1 in one text with Борис: the shared text is on the screen. end: the server lets this page in no more. */
async function inRoom() {
  const user = userEvent.setup();
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "Хомуты и отвес");
  const state = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
  const payload = { ...views[N1].payload, body: { ru: "Хомуты и отвес" } };
  const lineage = { ref: N1.slice(4), room: "R", key: "K", origin: "O" };
  const copy = { ...lineage, base: { id: REV1, n: 1 }, payload, state, slot: "ru", dirty: false };
  const posted = cloudNote(copy);
  const kept = { copy: true };
  server.use(
    http.get("/api/v1/live/drafts/:ref", () => (kept.copy ? HttpResponse.json(copy) : problem(404, "нет"))),
    http.put("/api/v1/live/drafts/:ref", () => HttpResponse.json({ ref: N1.slice(4), saved: "device" })),
    http.delete("/api/v1/live/drafts/:ref", () => {
      kept.copy = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { router } = await renderWithApp(
    <>
      <RecordPage recordRef={N1} />
      <UndoToasts />
    </>,
    `/atom/${N1}`,
  );
  await screen.findByText("Правки видны только вам");
  await user.click(screen.getByRole("button", { name: "Править" }));
  await waitFor(() => expect(posted.some((x) => x.type === "room.resume")).toBe(true));
  const stream = liveStream as unknown as { handle: (event: string, data: string) => void };
  const say = (event: string, data: Record<string, unknown>) =>
    act(() => stream.handle(event, JSON.stringify({ crystal: TEAM, ...data })));
  const you = { uid: "me", name: "Анна" };
  const { body: _text, ...fields } = payload;
  say("room.open", {
    ...lineage,
    record: N1.slice(4),
    update: state,
    version: 1,
    base: 1,
    base_id: REV1,
    slot: "ru",
    fields,
    you: 1,
    people: [
      { ...you, n: 1, color: 0 },
      { uid: "b", name: "Борис", n: 2, color: 1 },
    ],
    try: posted.find((x) => x.type === "room.resume")?.try,
  });
  await screen.findByText("Вместе: Борис");
  const title = () => screen.findByRole("textbox", { name: "Название" });
  /** At the head of the text. */
  const type = async (text: string) => {
    const field = await screen.findByRole("textbox", { name: "Текст записи" });
    const view = EditorView.findFromDOM(field);
    act(() => view?.dispatch({ changes: { from: 0, insert: text }, userEvent: "input.type" }));
  };
  const end = (status: number, code?: string) => {
    server.use(http.post("/api/v1/live", () => problem(status, "нет", undefined, code)));
    say("hello", { live: true, open: true, you, editing: [], features: ["together"] });
  };
  return { user, router, title, type, end, kept };
}
const NAME = PLACE.base;

test.each([
  [403, undefined, `Доступ к «${TEAM_NAME}» закрыт.`],
  [403, "forbidden", `В «${TEAM_NAME}» вам теперь можно только читать.`],
  [410, "gone", `Этой записи в «${TEAM_NAME}» больше нет.`],
  [409, "open_elsewhere", null],
  [403, "bad_key", null],
])("a room that is over (%s %s): one line, and no letter is lost in it or after it", async (...ends) => {
  const [status, code, lost] = ends;
  const { user, title, type, end, kept } = await inRoom();
  // what is typed in the source would not reach the others
  fireEvent.keyDown(window, { ctrlKey: true, code: "Backslash" });
  expect(screen.queryByRole("textbox", { name: "Исходник записи" })).toBeNull();
  await user.type(await title(), " М-2");
  await type("Наш ");
  end(status, code);
  const words = await screen.findByText(lost ? "Здесь больше нельзя писать" : "Дальше пишете только вы");
  const line = words.closest(".rec__meta") as HTMLElement;
  if (lost) within(line).getByRole("button", { name: `${lost} Ваш текст не пропал.` });
  expect(line.querySelectorAll(".sessline")).toHaveLength(1);
  // one button: what would store nothing is not there
  const button = (name: string) => screen.queryByRole("button", { name });
  expect(!!button("Готово")).toBe(!lost);
  expect(!!button("Сохранить у себя")).toBe(!!lost);
  // the text goes on in the ordinary editor
  expect(await title()).toHaveValue(`${NAME} М-2`);
  await waitFor(() => expect(kept.copy).toBe(false));
  await user.type(await title(), "!");
  await type("Весь ");
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(noEditor);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(`${NAME} М-2!`);
  expect(await screen.findByText("Весь Наш Хомуты и отвес")).toBeInTheDocument();
  await screen.findByText(lost ? "Ваш текст не записан" : "Правки видны только вам");
  expect(!!button("Сохранить у себя")).toBe(!!lost);
  expect(!!button("Править")).toBe(!lost);
  expect(loadDraft(DRAFT)).toMatchObject({
    label: `${NAME} М-2!`,
    body: "Весь Наш Хомуты и отвес",
    revision: 1,
    session: { state: "held" },
  });
  expect(landing(N1.slice(4))).toBe(false);
});

test("«Сохранить у себя» makes an own record of every letter; «Отменить» brings the page back", async () => {
  const { user, router, title, type, end } = await inRoom();
  const made: unknown[] = [];
  const away: unknown[] = [];
  server.use(
    http.post("/api/v1/records/:ref/versions/own", async ({ request }) => {
      made.push(await request.json());
      return HttpResponse.json({
        ref: A3,
        created: true,
        revision: 1,
        revision_id: REV2,
        changeset_id: null,
        answer: null,
        status: "draft",
      });
    }),
    http.post("/api/v1/records/away", async ({ request }) => {
      away.push(await request.json());
      return HttpResponse.json({ done: [A3], skipped: [] });
    }),
  );
  await user.type(await title(), " М-2");
  end(403);
  await screen.findByText("Здесь больше нельзя писать");
  await type("Наш ");
  await user.click(await screen.findByRole("button", { name: "Сохранить у себя" }));
  expect(await screen.findByText("Сохранено в «Основной»")).toBeInTheDocument();
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({
    base: REV1,
    payload: { kind: "note", label: { ru: `${NAME} М-2` }, body: { ru: "Наш Хомуты и отвес" } },
  });
  await waitFor(() => expect(router.state.location.pathname).toContain(A3.slice(4)));
  expect(loadDraft(DRAFT)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(router.state.location.pathname).toContain(N1.slice(4)));
  expect(away).toEqual([{ refs: [A3] }]);
  expect(await screen.findByText("Ваш текст не записан")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(`${NAME} М-2`);
  expect(loadDraft(DRAFT)).toMatchObject({ label: `${NAME} М-2`, body: "Наш Хомуты и отвес" });
});

test.each([false, true])("after a lost room «Готово» is not held up; a newer text: %s", async (newer) => {
  const { user, title, end } = await inRoom();
  const sent: unknown[] = [];
  const crystal = { id: TEAM, name: TEAM_NAME };
  const credit = { writer: "person:boris", person: { uid: A3.slice(4), name: "Борис Орлов" } };
  const theirs = { ...views[N1].payload, body: { ru: THEIRS } };
  server.use(
    http.get("/api/v1/records/:ref", ({ request }) => {
      const first = !newer || new URL(request.url).searchParams.get("revision") === "1";
      return HttpResponse.json(
        first
          ? { ...views[N1], crystal, revision_id: REV1 }
          : { ...views[N1], crystal, credit, revision: 2, revision_id: REV2, payload: theirs },
      );
    }),
    http.post("/api/v1/records/:ref/versions/draft/preview", () =>
      HttpResponse.json({
        base: null,
        digest: "sha256:draft",
        heads: { mine: REV1, other: REV2 },
        joined: 0,
        places: [PLACE],
        result: { payload: views[N1].payload, changes: [], digest: "sha256:joined", open: 1 },
        status: "draft",
        exposes: { chats: [], catalyst: false },
      }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(...((await request.json()) as { proposals: unknown[] }).proposals);
      return HttpResponse.json(written("none"));
    }),
  );
  await user.type(await title(), " М-2");
  end(409, "open_elsewhere");
  await screen.findByText("Дальше пишете только вы");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(noEditor);
  if (newer) {
    const line = await anotherEdit();
    expect(line).toHaveTextContent("Есть правка: Борис Орлов");
    expect(within(line).getByRole("button", JOIN)).toBeInTheDocument();
    flushAll();
    expect(sent).toEqual([]);
    expect(loadDraft(DRAFT)).toMatchObject({ label: `${NAME} М-2`, body: "Хомуты и отвес", revision: 1 });
  } else {
    await waitFor(() => expect(wayOf(N1.slice(4))).toBe("waits"));
    flushAll();
    await waitFor(() => expect(sent).toHaveLength(1));
    const payload = { label: { ru: `${NAME} М-2` }, body: { ru: "Хомуты и отвес" } };
    expect(sent[0]).toMatchObject({ base_revision: 1, payload });
  }
});

test("the question of another stands in the line of the record, with its answers, and once", async () => {
  const user = userEvent.setup();
  const posted = cloudNote(null);
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  expect(await screen.findByText("Борис тоже правит")).toBeInTheDocument();
  const stream = liveStream as unknown as { handle: (event: string, data: string) => void };
  const ask = { crystal: TEAM, record: N1.slice(4), conn: "b1", from: { uid: "b", name: "Борис" } };
  act(() => stream.handle("ask", JSON.stringify(ask)));
  const words = await screen.findByText("Борис хочет писать вместе");
  const line = words.closest(".rec__meta") as HTMLElement;
  expect(line).not.toHaveTextContent("тоже правит");
  const answers = within(line).getAllByRole("button").slice(-2);
  expect(answers.map((b) => b.textContent)).toEqual(["Да", "Нет"]);
  await user.click(within(line).getByRole("button", { name: "Да" }));
  const yes = expect.objectContaining({ type: "answer", to: "b1", yes: true });
  await waitFor(() => expect(posted).toContainEqual(yes));
});

test("«Писать вместе» at «Борис правит» opens the editor and asks (spec-27 live-9)", async () => {
  const user = userEvent.setup();
  const posted = cloudNote(null);
  await renderWithApp(<RecordPage recordRef={N1} />, `/atom/${N1}`);
  expect(await screen.findByText("Борис правит")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Писать вместе" }));
  expect(await screen.findByRole("textbox", { name: "Название" })).toBeInTheDocument();
  expect(await screen.findByText("Ждём ответа: Борис")).toBeInTheDocument();
  const question = expect.objectContaining({ crystal: TEAM, type: "ask", record: N1.slice(4) });
  await waitFor(() => expect(posted).toContainEqual(question));
});
