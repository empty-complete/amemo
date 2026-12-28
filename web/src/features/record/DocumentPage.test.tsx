// The page of a document: its files and its bibliography on the page of every record, and one writing for both the text
// and the bibliography.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import views from "../../mocks/fixtures/records-b.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import ru from "../documents/i18n/ru.json";
import { emptyDraft } from "../write/proposal";
import { flushAll, resetQueue } from "../write/submitQueue";
import { RecordPage } from "./RecordPage";
import { useCard } from "./useCard";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const B = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000b1";
const ID = B.slice(4);
const FILE = "0193b7c2-5e1a-7d40-9f2e-0000000000f9";
type Payload = Record<string, unknown>;

/** What the service says of the document B: its record and its card, asked anew at each request. */
function documentIs(payload: () => Payload, card?: () => object, record?: () => object) {
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({ ...views[A3], ref: B, sources: [], payload: payload(), ...record?.() }),
    ),
    http.get(`/api/v1/documents/${ID}`, () =>
      HttpResponse.json({
        id: ID,
        card: ID,
        revision: "0193b7c2-5e1a-7d40-9f2e-0000000000b2",
        label: "Отчёт",
        type: "report",
        status: "draft",
        bib: payload().bib ?? {},
        bib_en: null,
        bib_by: {},
        records: 0,
        proposals: 0,
        files: [],
        zotero: null,
        unread: false,
        ...card?.(),
      }),
    ),
  );
}
const open = (search = "") => renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}${search}`);
const pencil = () => screen.findByRole("button", { name: "Править" });
const done = () => screen.findByRole("button", { name: "Готово" });
const rows = () =>
  [...document.querySelectorAll(".rec__page .facts__row")].map((x) => [
    x.querySelector("dt")?.textContent,
    x.querySelector("dd")?.textContent,
  ]);

afterEach(() => {
  resetQueue();
  window.localStorage.clear();
});

test("a document joined into another leads to the one that stays, with no error", async () => {
  const into = { id: null, ref: A3, label: "Ветровые нагрузки на здания", auto: true };
  const when = { at: "2026-12-20T10:00:00Z", agent: "person:ann", undoable: true, why: null };
  documentIs(
    () => ({ kind: "document", label: { ru: "Ветровые нагрузки" }, bib: { type: "article-journal" } }),
    undefined,
    () => ({ status: "superseded", merge: { into: { ...into, ...when }, merged: [] } }),
  );
  server.use(
    http.get(`/api/v1/documents/${ID}`, () =>
      HttpResponse.json({ code: "not_found", title: "no such document" }, { status: 404 }),
    ),
  );
  await open();
  expect(await screen.findByRole("link", { name: "Ветровые нагрузки на здания" })).toBeInTheDocument();
  expect(screen.getByText(/^Объединена с/)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

const file = { object: FILE, version: 1, name: "Акт испытаний.pdf", kind: "file", size: 2_200_000, pages: 4 };
const source = {
  object: FILE,
  object_name: "Акт испытаний.pdf",
  object_kind: "file",
  object_version: 1,
  selectors: [],
  quote: "Мачта выдержала",
  verdict: "ok",
};

test("a document is read like every other record: its file, its fields in rows, its closed lines", async () => {
  const bib = {
    type: "report",
    title: "Акт испытаний",
    author: [{ family: "Орлов", given: "М." }],
    issued: { "date-parts": [[2026]] },
    language: "ru",
  };
  documentIs(
    () => ({
      kind: "document",
      label: { ru: "Акт испытаний" },
      summary_plain: { ru: "Мачта выдержала." },
      bib,
    }),
    () => ({ records: 8, files: [{ ...file, digest: null, state: "in_place" }] }),
    () => ({ sources: [source] }),
  );
  server.use(
    http.get(`/api/v1/documents/${FILE}/atoms`, () =>
      HttpResponse.json({ items: [{ id: A3.slice(4), label: "Прогиб мачты" }], next: null }),
    ),
  );
  await open();
  expect(await screen.findByRole("heading", { level: 1, name: "Акт испытаний" })).toBeInTheDocument();
  expect(screen.getByText("Мачта выдержала.")).toBeInTheDocument();
  expect(await screen.findByText(/^4 страницы, 2,1\sМБ$/)).toBeInTheDocument();
  await waitFor(() => expect(rows()).toContainEqual(["Авторы", "Орлов М."]));
  expect(rows()).toContainEqual(["Год", "2026"]);
  // what one seldom looks for waits, and nobody is asked to approve the card
  expect(rows().map(([name]) => name)).not.toContain("Язык");
  expect(screen.queryByText("Черновик")).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Записи отсюда 8" }));
  expect(await screen.findByRole("link", { name: /Прогиб мачты/ })).toBeInTheDocument();
});

/** A document read from Zotero by «Прочитать» only: no file of its own yet, and a highlight that came with it. */
function unreadCard(answers: { trash: boolean; refused?: string }) {
  const asked: string[] = [];
  let read = false;
  const highlight = {
    id: "z.user.H2J3K4L5",
    text: "потери достигают трети",
    page: 2,
    page_label: "34",
    comment: null,
    color: null,
    author: null,
    record: null,
    can: true,
  };
  const files = [{ ...file, name: "otchet.pdf", digest: null, state: "in_place" }];
  documentIs(
    () => ({ kind: "document", label: { ru: "Отчёт 17" }, bib: { type: "report", title: "Отчёт 17" } }),
    () => ({
      files: read ? files : [],
      zotero: { library: "user", item: "R2S3T4U5", trash: answers.trash },
      unread: !read,
    }),
    () => ({ sources: read ? [{ ...source, object_name: "otchet.pdf" }] : [] }),
  );
  server.use(
    http.get(`/api/v1/documents/${ID}/highlights`, () =>
      HttpResponse.json({ failed: false, highlights: [highlight] }),
    ),
    http.post("/api/v1/zotero/read-file", async ({ request }) => {
      asked.push(`read ${((await request.json()) as { card: string }).card}`);
      if (answers.refused)
        return HttpResponse.json(
          { type: "about:blank", title: "refused", status: 409, code: answers.refused },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      read = true;
      return HttpResponse.json({ object: FILE, version: 1 });
    }),
    http.post(`/api/v1/objects/${FILE}/versions/1/copy`, () => {
      asked.push("copy");
      return HttpResponse.json({ state: "copy" });
    }),
  );
  return asked;
}
const openFile = () => screen.findByRole("button", { name: ru.docs.file.do.open });

test("a file of Zotero not read yet stands «В Zotero» and opens; its highlights are a closed line", async () => {
  const tab = { location: { href: "" }, close: vi.fn() };
  const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  const asked = unreadCard({ trash: false });
  await open();
  const press = await openFile();
  const zotero = screen.getByRole("link", { name: "В Zotero" });
  expect(zotero).toHaveAttribute("href", "zotero://select/library/items/R2S3T4U5");
  await userEvent.click(await screen.findByRole("button", { name: "Выделения 1" }));
  expect(await screen.findByText("потери достигают трети")).toBeInTheDocument();
  expect(asked).toEqual([]);
  await userEvent.click(press);
  await waitFor(() => expect(tab.location.href).toContain(`/objects/${FILE}/versions/1/content`));
  expect(asked).toEqual([`read ${ID}`]);
  // the document has its file now: the usual line of a source
  expect(await screen.findByText("otchet.pdf")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "В Zotero" })).toBeNull();
  opened.mockRestore();
});

test("a file of Zotero not read yet: a refusal is named, in the trash «Хранить копию» reads and keeps it", async () => {
  const tab = { location: { href: "" }, close: vi.fn() };
  const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  const refused = unreadCard({ trash: true, refused: "zotero_closed" });
  const { unmount } = await open();
  await userEvent.click(await openFile());
  expect(await screen.findByRole("alert")).toHaveTextContent("Zotero закрыт.");
  expect(tab.close).toHaveBeenCalled();
  expect(refused).toEqual([`read ${ID}`]);
  unmount();
  opened.mockRestore();

  const asked = unreadCard({ trash: true });
  await open();
  expect(await screen.findByText("В корзине Zotero.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.docs.file.do.keep }));
  await waitFor(() => expect(asked).toEqual([`read ${ID}`, "copy"]));
});

const REASON = "Укажите источник записи";
/** A document with a text and a bibliography. The service keeps what is written, or refuses it. */
function writable(answers: { refuse?: boolean } = {}) {
  const sent: { base_revision?: number; payload: Payload }[] = [];
  const now = {
    revision: 1,
    payload: {
      kind: "document",
      label: { ru: "Отчёт" },
      body: { ru: "Текст отчёта." },
      bib: { type: "report", publisher: "Наука" },
    } as Payload,
  };
  documentIs(
    () => now.payload,
    undefined,
    () => ({ revision: now.revision }),
  );
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: typeof sent };
      sent.push(...proposals);
      if (answers.refuse) {
        const issue = { code: "template", severity: "violation", message: REASON, ref: "@x", path: "" };
        return HttpResponse.json(
          { type: "about:blank", title: "refused", status: 422, code: "check_rejected", issues: [issue] },
          { status: 422, headers: { "content-type": "application/problem+json" } },
        );
      }
      now.revision += 1;
      now.payload = proposals[0]?.payload ?? now.payload;
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [{ ref: B, record_id: ID }],
        queued: [],
        report: {},
      });
    }),
  );
  return sent;
}
const year = () => screen.findByLabelText(ru.docs.field.issued);

/** The title and the year typed over the document, and «Готово». */
async function typeBoth() {
  const user = userEvent.setup();
  await open();
  await user.click(await pencil());
  const heading = await screen.findByRole("textbox", { name: "Заголовок" });
  await user.clear(heading);
  await user.type(heading, "Отчёт за год");
  // a filled field stands where it was read, an empty one under «Все поля»
  expect(await screen.findByLabelText(ru.docs.field.organisation)).toHaveValue("Наука");
  await user.click(screen.getByRole("button", { name: "Все поля" }));
  await user.type(await year(), "2024");
  await user.click(await done());
  return user;
}

test("the text and the bibliography of a document are one writing: one «Готово», one version, seen at once", async () => {
  const sent = writable();
  await typeBoth();
  // read on the page before the service has it
  await waitFor(() => expect(rows()).toContainEqual(["Год", "2024"]));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Отчёт за год");
  expect(sent).toEqual([]);
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    base_revision: 1,
    payload: {
      label: { ru: "Отчёт за год" },
      body: { ru: "Текст отчёта." },
      bib: { type: "report", publisher: "Наука", issued: { "date-parts": [[2024]] } },
    },
  });
});

test("a refused bibliography stays on the page with the reason, and «Исправить» opens it as it was typed", async () => {
  const sent = writable({ refuse: true });
  const user = await typeBoth();
  await screen.findByRole("heading", { level: 1, name: "Отчёт за год" });
  flushAll();
  await user.click(await screen.findByRole("button", { name: "Исправить" }));
  expect(sent).toHaveLength(1);
  expect(await screen.findByRole("textbox", { name: "Заголовок" })).toHaveValue("Отчёт за год");
  expect(await year()).toHaveValue("2024");
  expect(screen.getByText(REASON)).toBeVisible();
});

test("a list of references leads to the year a document lacks, each time it is asked", async () => {
  documentIs(() => ({ kind: "document", label: { ru: "Отчёт" }, bib: { type: "report", title: "Отчёт" } }));
  const user = userEvent.setup();
  const { router } = await open("?field=issued");
  for (let press = 0; press < 2; press++) {
    // the writing is open, «Все поля» too, and the cursor stands in the field
    await waitFor(async () => expect(await year()).toHaveFocus());
    await user.keyboard("{Escape}");
    // a closed writing is not asked for any more: a reload shows the document
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.queryByLabelText(ru.docs.field.issued)).toBeNull();
    if (!press) await act(() => router.history.push(`/atom/${B}?field=issued`));
  }
});

test("what is typed over a bibliography stays while the document gets a new revision", async () => {
  const user = userEvent.setup();
  let tags: string[] = [];
  documentIs(
    () => ({ kind: "document", label: { ru: "Отчёт" }, bib: { type: "report", publisher: "Наука" }, tags }),
    undefined,
    () => ({ revision: tags.length ? 2 : 1 }),
  );
  const { client } = await open();
  await user.click(await pencil());
  const publisher = await screen.findByLabelText(ru.docs.field.organisation);
  await user.type(publisher, " и техника");
  tags = ["фасады"];
  await act(() => client.invalidateQueries({ queryKey: ["record", B] }));
  await waitFor(() => expect(client.getQueryData<{ revision: number }>(["record", B])?.revision).toBe(2));
  expect(publisher).toBeInTheDocument();
  expect(publisher).toHaveValue("Наука и техника");
});

/** The bibliography beside a shared text («Вместе»). */
function Beside({ typed }: { typed: string }) {
  const bib = { type: "report", publisher: "Наука" };
  const view = { ...views[A3], ref: B, payload: { kind: "document", bib } };
  const card = useCard(view as never, { kind: "document", team: {} } as never, true);
  const draft = { ...emptyDraft("document"), card: { bib: { ...bib, publisher: typed }, en: {} } };
  return <>{card?.fields({ draft, change: () => {} })?.read}</>;
}

test("beside a shared text the bibliography is read as it was typed", async () => {
  await renderWithApp(<Beside typed="Мир" />);
  expect(await screen.findByText("Мир")).toBeInTheDocument();
  expect(screen.queryByText("Наука")).toBeNull();
});
