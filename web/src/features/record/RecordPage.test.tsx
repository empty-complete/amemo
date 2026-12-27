import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import views from "../../mocks/fixtures/records-b.json";
import session from "../../mocks/fixtures/session.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { flushAll } from "../write/submitQueue";
import { RecordPage } from "./RecordPage";

vi.mock("../source/PdfPage", () => ({
  default: ({ page }: { page: number }) => <div>PDF, страница {page}</div>,
}));

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const A16 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";
const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";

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
  [{ writer: "model:keeper", role: "unknown_specialist" }, "AI"],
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
  const v = await screen.findByRole("region", { name: "Запись, как её получает AI" });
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

test("нет записи — 404 словами", async () => {
  await renderWithApp(<RecordPage recordRef="atm:нет" view="human" />, "/atom/atm:нет");
  expect(await screen.findByRole("alert")).toHaveTextContent("Записи atm:нет нет");
});

test("источник — диапазон листа: панель показывает таблицу с процитированными ячейками", async () => {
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
  await user.click(screen.getByRole("button", { name: "Записать" }));
  flushAll();
  // the editor opens again on the refusal; the record is read again only after that, and the conflict still shows
  const conflict = await screen.findByRole("region", { name: "Сверьте черновик с записью" });
  expect(within(conflict).getAllByText(/бури/, { selector: "del" }).length).toBeGreaterThan(0);
  expect(within(conflict).getAllByText(/ливня/, { selector: "ins" }).length).toBeGreaterThan(0);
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
      return undefined;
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
