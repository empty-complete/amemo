import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import * as Y from "yjs";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import objects from "../../mocks/fixtures/objects-b.json";
import views from "../../mocks/fixtures/records-b.json";
import session from "../../mocks/fixtures/session.json";
import templates from "../../mocks/fixtures/templates.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { teamWorkMock } from "../../mocks/teamWork";
import { renderWithApp } from "../../test/render";
import { ownerKey, selectedOf, spendSelected, visible } from "../chat/context";
import { rememberTarget } from "../crystals/choice";
import { liveStream } from "../live/stream";
import { draftKey, loadDraft, saveDraft } from "../write/drafts";
import { type Draft, fromPayload, type Template } from "../write/proposal";
import { flushAll, landing, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { OPEN_MS, RecordPage } from "./RecordPage";

vi.mock("../source/PdfPage", () => ({
  default: ({ page }: { page: number }) => <div>PDF, страница {page}</div>,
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

test("запись: путь, заголовок, свойства, тело, источники, связи; технические поля скрыты", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(
    await screen.findByRole("heading", { level: 1, name: "Погрешность влажности В-2: ±2 %" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "О чём" })).toHaveTextContent(
    "Метеоплощадка / Метеостанция МС-1 / Датчик влажности В-2",
  );
  const props = screen.getByLabelText("Свойства");
  expect(await within(props).findByText("Параметр")).toBeInTheDocument();
  expect(within(props).getByText("🌱 росток")).toBeInTheDocument();
  expect(screen.getByText("±2 % в диапазоне 10…90 %", { selector: ".bigvalue" })).toBeInTheDocument();
  expect(screen.getByText(/Ждёт решения: Модель сомневается/)).toBeInTheDocument();
  expect(
    (await screen.findAllByRole("link", { name: "Нужен ли обогрев В-2 зимой?" })).length,
  ).toBeGreaterThan(0);
  await waitFor(() => expect(document.querySelector(".prose .katex-display")).not.toBeNull());
  expect(screen.getByRole("region", { name: "Связи" })).toHaveTextContent("см. также →");
  expect(screen.getByRole("complementary", { name: "Источник" })).toHaveTextContent("Цитата найдена");
  expect(screen.queryByText(/sha256/)).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Вложения" })).not.toBeInTheDocument();
});

test.each([
  [
    { writer: "model:keeper", role: "catalyst", observed_model: "Astra 6.3", effort: "xhigh" },
    "Каталист · Astra 6.3 XHigh",
  ],
  [
    { writer: "model:keeper", role: "researcher", observed_model: "Astra 6.3", effort: "high" },
    "Исследователь · Astra 6.3 High",
  ],
  [{ writer: "model:keeper" }, "Каталист"],
  [{ writer: "model:keeper", role: "dialectician", observed_model: "gpt-5.4" }, "Диалектик · GPT-5.4"],
  [{ writer: "model:keeper", role: "reviewer" }, "Рецензент"],
  [{ writer: "model:keeper", role: "unknown_specialist" }, "Агент"],
  [{ writer: "model:claude-code" }, "Claude Code"],
  [{ writer: "person:ann", person: { uid: A3.slice(4), name: "Анна" } }, "Анна"],
  [{ writer: null }, "Автор неизвестен"],
])("открытая версия показывает подпись текста %j", async (credit, signature) => {
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[A3], agent: "person:importer", credit }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const props = await screen.findByLabelText("Свойства");
  expect(within(props).getByText(String(signature))).toBeInTheDocument();
  expect(props).not.toHaveTextContent(/claude-code|importer/);
});

test("источник и вложение открывают свои закреплённые версии", async () => {
  const record = views[A3];
  const attachmentId = "0193b7c2-5e1a-7d40-9f2e-0000000000a2";
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...record,
        attachments: ["Полевые заметки.txt", "Замеры.txt"].map((label) => ({
          object: `obj:${attachmentId}`,
          object_version: 3,
          digest: `sha256:${"a".repeat(64)}`,
          label,
          media_type: "text/plain",
        })),
      }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const sources = await screen.findByRole("region", { name: "Источники" });
  const files = screen.getByRole("region", { name: "Вложения" });
  expect(sources).toHaveTextContent("Руководство_МС-1.pdf");
  expect(sources).not.toHaveTextContent("Полевые заметки.txt");
  expect(files).not.toHaveTextContent("Руководство_МС-1.pdf");
  expect(within(files).getByRole("link", { name: "Полевые заметки.txt версия файла 3" })).toHaveAttribute(
    "href",
    `${location.origin}/api/v1/objects/${attachmentId}/versions/3/content?now=1`,
  );
  expect(within(files).getByRole("link", { name: "Замеры.txt версия файла 3" })).toHaveAttribute(
    "href",
    `${location.origin}/api/v1/objects/${attachmentId}/versions/3/content?now=1`,
  );
  const panel = screen.getByRole("complementary", { name: "Источник" });
  expect(within(panel).getByRole("link", { name: "Открыть файл" })).toHaveAttribute(
    "href",
    `${location.origin}/api/v1/objects/0193b7c2-5e1a-7d40-9f2e-0000000000a1/versions/2/content`,
  );
});

test("an incoming link says what the other record is to this one (read-13 records-3)", async () => {
  const link = (id: string, rel: string) => ({
    id,
    rel,
    direction: "in",
    other: { ref: A16, label: `Запись ${id}`, kind: "fact" },
    note: null,
    confidence: null,
  });
  server.use(
    http.get("/api/v1/records/:ref/links", () =>
      HttpResponse.json([
        link("1", "supports"),
        link("2", "used_in"),
        link("3", "contradicts"),
        link("4", "governed_by"),
      ]),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await screen.findByRole("link", { name: "Запись 4" });
  const words = [...document.querySelectorAll(".rel .r")].map((e) => e.textContent);
  expect(words).toEqual(["подтверждается", "использует", "противоречит", "← governed_by"]);
});

test("[[ссылка]] в теле ведёт на запись из связей", async () => {
  const { router } = await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await screen.findByRole("region", { name: "Связи" });
  const link = await waitFor(
    () => {
      const a = document.querySelector<HTMLAnchorElement>(".prose a.wiki");
      expect(a?.textContent).toBe("Нужен ли обогрев В-2 зимой?");
      expect(a?.getAttribute("href")).toMatch(/\/atom\/atm(:|%3A)/);
      return a as HTMLAnchorElement;
    },
    { timeout: 4000 },
  );
  expect(link).toBeTruthy();
  // ссылки по названию подтягиваются отдельным запросом и перерисовывают текст: щёлкаем по ссылке после этого
  await new Promise((r) => setTimeout(r, 150));
  await userEvent.click(document.querySelector<HTMLAnchorElement>(".prose a.wiki") as HTMLAnchorElement);
  await waitFor(() =>
    expect(decodeURIComponent(router.state.location.pathname)).toMatch(/^\/atom\/atm:.*18$/),
  );
});

test("несколько источников — переключатель меняет панель", async () => {
  await renderWithApp(<RecordPage recordRef={A16} view="human" />, `/atom/${A16}`);
  const panel = await screen.findByRole("complementary", { name: "Источник" });
  expect(panel).toHaveTextContent("Найдена приблизительно");
  await userEvent.click(
    within(panel).getByRole("radio", { name: "Источник 2" }).closest("button") ??
      within(panel).getByRole("radio", { name: "Источник 2" }),
  );
  expect(panel).toHaveTextContent("Наблюдения_ноябрь.xlsx");
  expect(panel).toHaveTextContent("лист В-2, B4:C9");
  expect(panel).toHaveTextContent("Место не подтверждено цитатой");
});

test("исходник — шапка и тело текстом, только чтение", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="source" />, `/atom/${A3}?view=source`);
  const src = await screen.findByLabelText("Исходник записи");
  expect(src).toHaveTextContent("kind: parameter");
  expect(src).toHaveAttribute("aria-readonly", "true");
});

test("как видит агент — тело записи YAML", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="agent" />, `/atom/${A3}?view=agent`);
  const v = await screen.findByRole("region", { name: "Запись, как её получает агент" });
  expect(v).toHaveTextContent("summary_plain:");
  expect(v).toHaveTextContent("verdict: ok");
});

test("заметка человека без источника — основание словами", async () => {
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  expect(await screen.findByRole("complementary", { name: "Источник" })).toHaveTextContent(
    "Основание: слово автора",
  );
  expect(document.querySelector(".prose strong")?.textContent).toBe("верхний и средний");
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
  await waitFor(() => expect(attributes(".note > .prose")).toEqual(expected));
  await userEvent.click(await screen.findByRole("button", { name: /^Править,/ }));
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
  await waitFor(() => expect(document.querySelector(".note > .prose")).not.toBeNull());
  expect(asked).toEqual([]);
});

test("нет записи — 404 словами", async () => {
  await renderWithApp(<RecordPage recordRef="atm:нет" view="human" />, "/atom/atm:нет");
  expect(await screen.findByRole("alert")).toHaveTextContent("Записи atm:нет нет");
});

test("источник — диапазон листа: панель показывает таблицу с процитированными ячейками", async () => {
  // the cited version is here: the sample's own is replaced by a newer one, and then the panel says so instead
  const book = objects["0193b7c2-5e1a-7d40-9f2e-0000000000a2"];
  const versions = book.versions.map((v) => ({ ...v, state: "copy" }));
  server.use(http.get(`/api/v1/objects/${book.id}`, () => HttpResponse.json({ ...book, versions })));
  await renderWithApp(<RecordPage recordRef={A16} view="human" />, `/atom/${A16}`);
  const panel = await screen.findByRole("complementary", { name: "Источник" });
  await userEvent.click(
    within(panel).getByRole("radio", { name: "Источник 2" }).closest("button") ??
      within(panel).getByRole("radio", { name: "Источник 2" }),
  );
  expect(await within(panel).findByRole("tab", { name: "В-2" })).toBeInTheDocument();
  expect(within(panel).queryByText(/превью нет/)).not.toBeInTheDocument();
});

test("правая панель: вкладки — виджеты места side; плагин добавляет свою, выключенный плагин ядра пропадает", async () => {
  const { registry } = await import("../../app/registry-instance");
  const { setCorePlugin } = await import("../settings/store");
  if (!registry.plugins.has("test.side"))
    registry.register({
      id: "test.side",
      widgets: [
        {
          id: "test.side.notes",
          title: { ru: "Пометки", en: "Notes" },
          slots: ["side"],
          component: ({ recordRef }) => <p>пометки к {recordRef}</p>,
        },
      ],
    });
  setCorePlugin("map.record", false);
  try {
    const user = userEvent.setup();
    await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
    const tabs = await screen.findByRole("tablist", { name: "Источник и окрестность" });
    expect(within(tabs).queryByRole("tab", { name: "Окрестность" })).not.toBeInTheDocument();
    await user.click(within(tabs).getByRole("tab", { name: "Пометки" }));
    expect(await screen.findByText(`пометки к ${A3}`)).toBeInTheDocument();
  } finally {
    setCorePlugin("map.record", true);
  }
});

test("the property «Кристалл» names the record's crystal", async () => {
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const props = await screen.findByLabelText("Свойства");
  const row = (await within(props).findByText("Кристалл")).closest(".prop") as HTMLElement;
  expect(within(row).getByTitle("Основной")).toHaveTextContent("Основной");
});

test("a record of kind document with a text of its own keeps the text, and its card is drawn under it", async () => {
  const record = views[A3];
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...record,
        payload: {
          kind: "document",
          label: { ru: "Отчёт об обследовании" },
          body: { ru: "Две страницы текста обследования." },
        },
      }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Отчёт об обследовании" })).toBeInTheDocument();
  expect(screen.getByText("Две страницы текста обследования.")).toBeInTheDocument();
  expect(await screen.findByRole("region", { name: "Ссылка" })).toBeInTheDocument();
});

test("on the page of a team server a record of kind document opens as a note: the card addresses are off there", async () => {
  const record = views[A3];
  let asked = false;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false, role: "member" })),
    http.get("*/api/v1/documents/types", () => {
      asked = true;
      return problem(403, "off_in_team");
    }),
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...record,
        sources: [],
        payload: { kind: "document", label: { ru: "Отчёт об испытаниях" } },
      }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Отчёт об испытаниях" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  expect(asked).toBe(false);
});

test("what is typed in the form of a card stays when the card gets a new revision", async () => {
  const user = userEvent.setup();
  const CARD = "atm:0190f0a0-0000-7000-8000-000000000001";
  let revision = 1;
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: CARD,
        revision,
        sources: [],
        payload: { kind: "document", label: { ru: "Ветер" }, bib: { type: "document", title: "Ветер" } },
      }),
    ),
  );
  const { client } = await renderWithApp(<RecordPage recordRef={CARD} view="human" />, `/atom/${CARD}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.clear(screen.getByLabelText("Название"));
  await user.type(screen.getByLabelText("Название"), "Ветер и снег");
  revision = 2;
  await client.invalidateQueries({ queryKey: ["record", CARD] });
  await waitFor(() => expect(client.getQueryData<{ revision: number }>(["record", CARD])?.revision).toBe(2));
  expect(screen.getByLabelText("Название")).toHaveValue("Ветер и снег");
});

test("an old document record without bib opens its form with the title from label and offers no «Верно»", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        status: "verified",
        sources: [],
        payload: { kind: "document", label: { ru: "Отчёт об испытаниях кронштейнов" } },
      }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  expect(screen.getByLabelText("Название")).toHaveValue("Отчёт об испытаниях кронштейнов");
  expect(screen.queryByRole("button", { name: "Верно" })).not.toBeInTheDocument();
});

test("a save refused for a stale revision shows the draft against the saved record", async () => {
  const user = userEvent.setup();
  const note = views[N1];
  let saved = false;
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json(
        saved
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править,/ }));
  const title = await screen.findByRole("textbox", { name: "Заголовок" });
  await user.clear(title);
  await user.type(title, "Крепление мачты после ливня");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  flushAll();
  // the editor opens again on the refusal; the record is read again only after that, and the conflict still shows
  const conflict = await screen.findByRole("region", { name: "Сверьте черновик с записью" });
  expect(within(conflict).getAllByText(/бури/, { selector: "del" }).length).toBeGreaterThan(0);
  expect(within(conflict).getAllByText(/ливня/, { selector: "ins" }).length).toBeGreaterThan(0);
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
 * places, head: what the preview of the merge answers; theirs: what else the other one changed. */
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
  const seen = { moved: false, previews: [] as unknown[], sent: [] as unknown[] };
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json(seen.moved ? other : note)),
    http.post("/api/v1/records/:ref/versions/draft/preview", async ({ request }) => {
      const asked = (await request.json()) as { payload: Record<string, unknown> };
      seen.previews.push(asked);
      return HttpResponse.json({
        base: null,
        digest: "sha256:draft",
        heads: { mine: REV1, other: head },
        joined: 1,
        places,
        result: {
          payload: { ...asked.payload, body },
          changes: [],
          digest: "sha256:joined",
          open: places.length,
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править,/ }));
  const title = await screen.findByRole("textbox", { name: "Заголовок" });
  await user.clear(title);
  await user.type(title, PLACE.mine);
  seen.moved = true;
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
  flushAll(); // past the time to undo
  return seen;
}
const CONFLICT = { name: "Сверьте черновик с записью" };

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
  expect(screen.queryByRole("region", CONFLICT)).toBeNull();
});

test("«Готово» shows a disputed place without sending anything (spec-27 live-5)", async () => {
  const seen = await saveBesideAnother({ places: [PLACE] });
  const conflict = await screen.findByRole("region", CONFLICT);
  expect(within(conflict).getAllByText(/ливня/, { selector: "ins" }).length).toBeGreaterThan(0);
  expect(seen.sent).toEqual([]);
});

test("«Готово» checks the revision when the record moves again (spec-27 live-5)", async () => {
  const seen = await saveBesideAnother({ head: REV3 });
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]).toMatchObject({ base_revision: 1 }); // refused as stale: nothing is written over
  expect(await screen.findByRole("region", CONFLICT)).toBeInTheDocument();
});

test("«Готово» after another hid the record does not overwrite that part (spec-27 live-5)", async () => {
  const seen = await saveBesideAnother({ theirs: { scope: { visibility: "private" } } });
  await waitFor(() => expect(seen.sent).toHaveLength(1));
  expect(seen.sent[0]).toMatchObject({ base_revision: 1 });
  expect(await screen.findByRole("region", CONFLICT)).toBeInTheDocument();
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  const write = async (text: string) => {
    await user.click(await screen.findByRole("button", { name: /^Править,/ }));
    const title = await screen.findByRole("textbox", { name: "Заголовок" });
    await user.clear(title);
    await user.type(title, text);
  };
  await write("Крепление мачты с опечаткай");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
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
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
  flushAll();
  await waitFor(() => expect(seen.sent).toHaveLength(2));
  expect(seen.sent.map((x) => x.base_revision)).toEqual([1, 2]);
  expect(seen.sent[1]).toMatchObject({ payload: { label: { ru: "Крепление мачты" } } });
  expect(seen.previews).toEqual([]);
});

test("another's save after one's own is joined from one's own (read-20 live-0)", async () => {
  const seen = await editTwice("Крепление мачты");
  // one's own save is no news in the open editor
  expect(screen.queryByText(/^Запись изменилась/)).toBeNull();
  seen.revisions.push({ ...seen.revisions[1], body: { ru: THEIRS } });
  await seen.press();
  await waitFor(() => expect(seen.previews).toHaveLength(1));
  expect(seen.previews[0]).toMatchObject({ base_revision: REV2 });
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  const pencil = () => screen.getByRole("button", { name: /^(Править|Готово),/ });
  const title = () => screen.findByRole("textbox", { name: "Заголовок" });
  await user.click(await screen.findByRole("button", { name: /^Править,/ }));
  await user.clear(await title());
  await user.type(await title(), "Крепление мачты");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
  flushAll();
  await screen.findByText(/^Не сохранилось/);
  await user.click(pencil());
  expect(await title()).toHaveValue("Крепление мачты");
  await user.type(await title(), " и отвес");
  await user.click(pencil());
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull());
  await user.click(pencil());
  expect(await title()).toHaveValue("Крепление мачты и отвес");
});

/** N1 in the editor with a new title, not written yet. */
async function typeTitle(text: string, user = userEvent.setup()) {
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править,/ }));
  const title = () => screen.findByRole("textbox", { name: "Заголовок" });
  await user.clear(await title());
  await user.type(await title(), text);
  return {
    user,
    title,
    pencil: () => user.click(screen.getByRole("button", { name: /^(Править|Готово),/ })),
    write: () => user.click(screen.getByRole("button", { name: "Готово" })),
  };
}
const noEditor = () => expect(screen.queryByRole("textbox", { name: "Заголовок" })).toBeNull();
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
  expect(await screen.findByText("Не сохранилось")).toBeInTheDocument();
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
  await screen.findByText(/^Не сохранилось/);
  await pencil();
  expect(await title()).toHaveValue("Крепление мачты"); // refused, and nothing is typed after it
  await user.click(await title());
  await user.keyboard("{Escape}");
  await waitFor(noEditor);
  expect(await screen.findByText(/^Не сохранилось/)).toBeInTheDocument();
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await waitFor(() => expect(document.querySelector(".prose")).toHaveTextContent(words));
  expect(screen.queryByText("Суть")).toBeNull(); // the same words under another name
  await user.click(screen.getByRole("button", { name: /^Править,/ }));
  await user.type(await screen.findByRole("textbox", { name: "Заголовок" }), " М-2");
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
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
      <RecordPage recordRef={N1} view="human" />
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
      <RecordPage recordRef={N1} view="human" />
      <form className="chat-compose">
        <textarea aria-label="Ваш вопрос" />
      </form>
    </>,
    `/atom/${N1}`,
  );
  await user.click(await screen.findByRole("button", { name: /^Править,/ }));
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
const COMPARED = { name: "Сверьте черновик с записью" };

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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: /^Править,/ }));
}

test("a draft the record already says all of is not compared: the editor opens on the record", async () => {
  await leftBehind();
  expect(await screen.findByRole("textbox", { name: "Заголовок" })).toHaveValue("Крепление мачты");
  expect(screen.queryByRole("region", COMPARED)).toBeNull();
  expect(loadDraft(DRAFT)).toBeNull();
});

test("a draft with one more letter or a link not written yet is compared as before", async () => {
  await leftBehind({ label: "Крепление мачты 2" });
  expect(await screen.findByRole("region", COMPARED)).toBeInTheDocument();
  expect(loadDraft(DRAFT)?.label).toBe("Крепление мачты 2");
  cleanup();
  await leftBehind({ links: { answers: [A16] } });
  expect(await screen.findByRole("region", COMPARED)).toBeInTheDocument();
  expect(loadDraft(DRAFT)?.links).toEqual({ answers: [A16] });
});

/** N1 is a record of a cloud crystal whose server offers «Вместе», and Борис edits it; copy: a text left here.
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

test("a shared text left here is said in reading, and «Продолжить» opens the editor in it (spec-27 live-1)", async () => {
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
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  const line = (await screen.findByText("Есть незаписанный текст")).closest(".recsync") as HTMLElement;
  expect(within(line).getByRole("button", { name: "Удалить" })).toBeInTheDocument();
  expect(posted).toEqual([]); // nothing goes out before the press
  await user.click(within(line).getByRole("button", { name: "Продолжить" }));
  expect(await screen.findByRole("textbox", { name: "Заголовок" })).toBeInTheDocument();
  const resumed = expect.objectContaining({ crystal: TEAM, type: "room.resume", key: "K" });
  await waitFor(() => expect(posted).toContainEqual(resumed));
});

test("«Сохранить своей версией» takes the typed text and its revision (spec-28 live-6)", async () => {
  const user = userEvent.setup();
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "Хомуты и отвес");
  const state = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
  const base = { id: REV1, n: 1 };
  const payload = { ...views[N1].payload, body: { ru: "Хомуты и отвес" } };
  const lineage = { ref: N1.slice(4), room: "R", key: "K", origin: "O" };
  const posted = cloudNote({ ...lineage, base, payload, state, slot: "ru", dirty: false });
  const made: unknown[] = [];
  let dropped = 0;
  server.use(
    http.put("/api/v1/live/drafts/:ref", () => HttpResponse.json({ ref: N1.slice(4), saved: "device" })),
    http.delete("/api/v1/live/drafts/:ref", () => {
      dropped += 1;
      return new HttpResponse(null, { status: 204 });
    }),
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
  );
  const { router } = await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await user.click(await screen.findByRole("button", { name: "Продолжить" }));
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
    people: [{ ...you, n: 1, color: 0 }],
    try: posted.find((x) => x.type === "room.resume")?.try,
  });
  expect(await screen.findByRole("button", { name: "Выйти" })).toBeInTheDocument(); // the shared text is on
  await user.type(screen.getByRole("textbox", { name: "Заголовок" }), " М-2");
  // the access ends: the server refuses this person's return
  server.use(http.post("/api/v1/live", () => problem(403, "нет")));
  say("hello", { live: true, open: true, you, editing: [], features: ["together"] });
  expect(await screen.findByText("Доступ закрыт, текст у вас")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Сохранить своей версией" }));
  await waitFor(() => expect(made).toHaveLength(1));
  expect(made[0]).toMatchObject({
    base: REV1,
    payload: {
      kind: "note",
      label: { ru: "Проверить крепление мачты после ветра М-2" },
      body: { ru: "Хомуты и отвес" },
    },
  });
  await waitFor(() => expect(router.state.location.pathname).toContain(A3.slice(4)));
  await waitFor(() => expect(dropped).toBe(1)); // it is in the own record now, not offered once more
});

test("«Вместе» at «Борис правит» opens the editor and asks (spec-27 live-9)", async () => {
  const user = userEvent.setup();
  const posted = cloudNote(null);
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  expect(await screen.findByText("Борис правит")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Вместе" }));
  expect(await screen.findByRole("textbox", { name: "Заголовок" })).toBeInTheDocument();
  expect(await screen.findByText("Ждём ответа: Борис")).toBeInTheDocument();
  const question = expect.objectContaining({ crystal: TEAM, type: "ask", record: N1.slice(4) });
  await waitFor(() => expect(posted).toContainEqual(question));
});

test("what is typed in the form of a card stays when accepted tags make the record a note", async () => {
  const user = userEvent.setup();
  const CARD = "atm:0190f0a0-0000-7000-8000-000000000001";
  let tags: string[] = [];
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: CARD,
        revision: tags.length ? 2 : 1,
        sources: [],
        payload: {
          kind: "document",
          label: { ru: "Ветер" },
          bib: { type: "document", title: "Ветер" },
          tags,
        },
      }),
    ),
  );
  const { client } = await renderWithApp(<RecordPage recordRef={CARD} view="human" />, `/atom/${CARD}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.clear(screen.getByLabelText("Название"));
  await user.type(screen.getByLabelText("Название"), "Ветер и снег");
  tags = ["фасады"];
  await client.invalidateQueries({ queryKey: ["record", CARD] });
  await waitFor(() => expect(client.getQueryData<{ revision: number }>(["record", CARD])?.revision).toBe(2));
  expect(screen.getByLabelText("Название")).toHaveValue("Ветер и снег");
});

test("the first card save of an old record with a title in two languages keeps both", async () => {
  const user = userEvent.setup();
  const sent: { payload?: Record<string, unknown> } = {};
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        sources: [],
        payload: { kind: "document", label: { ru: "Отчёт", en: "Report" } },
      }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      const body = (await request.clone().json()) as { proposals: { payload: Record<string, unknown> }[] };
      sent.payload = body.proposals[0]?.payload;
      return undefined;
    }),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(sent.payload).toBeDefined());
  expect(sent.payload?.bib).toMatchObject({ title: "Отчёт", language: "ru" });
  expect(sent.payload?.bib_en).toEqual({ title: "Report" });
});

test.each([
  ["Wind loads", { title: "Wind loads" }],
  ["", undefined],
])("the Latin title %j goes with the save of the card", async (title, expected) => {
  const user = userEvent.setup();
  const CARD = "atm:0190f0a0-0000-7000-8000-000000000001";
  const sent: { payload?: Record<string, unknown> } = {};
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: CARD,
        sources: [],
        payload: {
          kind: "document",
          label: { ru: "Ветер", en: "Wind of change" },
          bib: { type: "article-journal", title: "Ветер", language: "ru" },
          bib_en: { title: "Wind of change" },
        },
      }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      const body = (await request.clone().json()) as { proposals: { payload: Record<string, unknown> }[] };
      sent.payload = body.proposals[0]?.payload;
      return HttpResponse.json({
        changeset_id: "0190f0a0-0000-7000-8000-0000000000c1",
        complete: true,
        records: [{ ref: CARD, record_id: CARD.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  await renderWithApp(<RecordPage recordRef={CARD} view="human" />, `/atom/${CARD}`);
  await user.click(await screen.findByRole("button", { name: "Править" }));
  await user.click(screen.getByRole("button", { name: "Ещё поля" }));
  const field = screen.getByLabelText("Название латиницей");
  expect(field).toHaveValue("Wind of change");
  await user.clear(field);
  if (title) await user.type(field, title);
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() => expect(sent.payload).toBeDefined());
  expect(sent.payload?.bib_en).toEqual(expected);
});

const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const INBOX = "0193b7c2-0000-7000-8000-00000000c002";
const LAB = "0193b7c2-0000-7000-8000-00000000c003";

/** A value and a question written by the properties of the sensor, a record of this crystal: what the toasts say, and
 * the crystal each batch names. */
async function filledIn(home: string) {
  const own = { main: false, created_at: "2026-12-01T10:00:00Z" };
  db.crystals.push(
    { ...own, id: INBOX, name: "Входящие", purpose: "inbox" },
    { ...own, id: LAB, name: "Лаборатория" },
  );
  db.placement[SENSOR] = home;
  const sent: Record<string, string | undefined> = {};
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as {
        crystal?: string;
        proposals: { payload: { kind: string } }[];
      };
      sent[body.proposals[0]?.payload.kind ?? ""] = body.crystal;
      return HttpResponse.json({
        changeset_id: "0190f0a0-0000-7000-8000-0000000000c1",
        complete: true,
        records: [],
        queued: [],
        report: {},
      });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <RecordPage recordRef={SENSOR} view="human" />
      <UndoToasts />
    </>,
    `/atom/${SENSOR}`,
  );
  const fields = within(await screen.findByRole("region", { name: "Условия" }));
  await user.click(fields.getByRole("button", { name: "Нужно" }));
  await user.type(fields.getByRole("textbox", { name: "Рабочая температура" }), "-40{Enter}");
  await user.click(fields.getByRole("button", { name: "Нужно" }));
  await user.click(fields.getByRole("button", { name: "Не знаю, запишу вопрос" }));
  const said = [...document.querySelectorAll(".undo span")].map((x) => x.textContent);
  act(flushAll);
  await waitFor(() => expect(Object.keys(sent)).toHaveLength(2));
  return { said, sent };
}

test("a property is written into the crystal of its record, not where the capture field points", async () => {
  rememberTarget(INBOX);
  expect(await filledIn(LAB)).toEqual({
    said: ["Записано: значение", "Записано: вопрос"],
    sent: { parameter: LAB, question: LAB },
  });
});

test("a cloud crystal that takes no values: the value stays here and the toast says so", async () => {
  connectTeam();
  // the kinds of a cloud crystal nobody has changed
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "deviation", "question", "note"], team: true });
  rememberTarget(TEAM);
  expect(await filledIn(TEAM)).toEqual({
    said: ["Сохранено, видно только вам", `Сохранено, увидят в «${TEAM_NAME}»`],
    sent: { parameter: INBOX, question: TEAM },
  });
});
