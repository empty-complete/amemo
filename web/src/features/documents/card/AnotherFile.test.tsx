// Another file of a card (literature 6.5, 6.10): one without a file receives it by «Выбрать», and the other file
// «Указать» has met joins the card by «Ещё файл». The bytes or the ticket go to /documents/add, then the card gets the
// id of the file; no path is shown.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../../api/schema";
import { i18n } from "../../../app/i18n";
import views from "../../../mocks/fixtures/records-b.json";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { waitingSave } from "../../../test/waitingSave";
import { resetQueue } from "../../write/submitQueue";
import { FileBlock } from "../FileBlock";
import ru from "../i18n/ru.json";
import { AnotherFile, AttachmentResult } from "./AnotherFile";
import CardLines from "./CardLines";

type S = components["schemas"];

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c1";
const OLD = "0190a000-0000-7000-8000-00000000f1d0";
const FILE = "0190a000-0000-7000-8000-00000000f1d1";
const FIRST = "0193b7c2-5e1a-7d40-9f2e-0000000000f1";
const SECOND = "0193b7c2-5e1a-7d40-9f2e-0000000000f2";
const ANOTHER = ru.docs.file.do.another_file;
const attachment = { card: CARD, object: FILE, version: 1, name: "ветер.pdf" };
const record = (sources: S["SourceView"][]) =>
  http.get("/api/v1/records/:ref", ({ params }) =>
    HttpResponse.json({ ...views[A3], ref: params.ref, sources }),
  );

const object = (id: string, state: string) =>
  ({
    id,
    kind: "file",
    versions: [
      {
        n: 1,
        digest: `sha256:${"b".repeat(64)}`,
        size: 400,
        recorded_at: "2026-12-21T10:00:00Z",
        cited_by: 0,
        state,
      },
    ],
    cited_by: [],
    logical_paths: [],
    cards: [{ id: `atm:${CARD}`, label: "Ветер", part: null, short: "Ветер" }],
  }) as unknown as S["ObjectView"];

const refused = (code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: "No", status: 409, code },
    { status: 409, headers: { "Content-Type": "application/problem+json" } },
  );
const added = () =>
  HttpResponse.json({
    added: [{ id: FILE, version: 1, name: "ветер.pdf", created: true, changing: false, pages: 3 }],
    refused: [],
  });

/** Every request of the way to the card, in order. */
function way(add: (sent: unknown) => Response = added, quotes?: S["QuotesFound"]) {
  const sent: unknown[] = [];
  server.use(
    http.post("/api/v1/documents/add", async ({ request }) => {
      const { searchParams } = new URL(request.url);
      const body = searchParams.has("source") ? Object.fromEntries(searchParams) : await request.json();
      sent.push(body);
      return add(body);
    }),
    http.post(`/api/v1/documents/${CARD}/files`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ added: true, quotes });
    }),
    http.post(`/api/v1/objects/${OLD}/versions/1/place`, () => refused("other_file")),
  );
  return sent;
}

afterEach(() => {
  resetQueue();
  delete (window as { __TAURI__?: unknown }).__TAURI__;
});

test("a document made from a DOI receives a file by «Выбрать» in the file row", async () => {
  const sent = way();
  const card: S["DocumentCard"] = {
    id: CARD,
    card: CARD,
    revision: CARD,
    label: "Ветер",
    type: "article-journal",
    status: "draft",
    bib: { type: "article-journal", title: "Ветер" },
    bib_en: null,
    bib_by: {},
    records: 0,
    proposals: 0,
    files: [],
  };
  const file = {
    object: FILE,
    version: 1,
    name: "ветер.pdf",
    kind: "file",
    size: 400,
    pages: 3,
    digest: null,
    state: "in_place",
  };
  server.use(
    http.get(`/api/v1/documents/${CARD}`, () =>
      HttpResponse.json({ ...card, files: sent.length === 2 ? [file] : [] }),
    ),
  );
  const view = {
    ...views[A3],
    ref: `atm:${CARD}`,
    sources: [],
    payload: { kind: "document", label: { ru: "Ветер" }, bib: card.bib },
  } as unknown as S["RecordView"];
  await renderWithApp(<CardLines view={view} may />);
  const field = await screen.findByText(ru.docs.file.title, { selector: "dt" });
  expect(field.closest("dl")).toHaveClass("facts");
  expect(field.nextElementSibling).toHaveTextContent(ru.docs.do.choose);
  expect(screen.queryByText(ru.docs.card.no_file)).toBeNull();
  const pdf = new File(["%PDF-1.4"], "ветер.pdf", { type: "application/pdf" });
  await userEvent.upload(screen.getByLabelText(ru.docs.do.choose, { selector: "input" }), pdf);
  await waitFor(() =>
    expect(sent).toEqual([
      { name: "ветер.pdf", source: "picker" },
      { object: FILE, version: 1 },
    ]),
  );
  // the record names its file now: that line is of its sources
  await waitFor(() => expect(field).not.toBeInTheDocument());
});

test("after a wrong file one can choose the right file without attaching the wrong one", async () => {
  const sent = way();
  const places: unknown[] = [];
  server.use(
    http.post(`/api/v1/objects/${OLD}/versions/1/place`, async ({ request }) => {
      places.push(await request.json());
      return places.length === 1 ? refused("other_file") : HttpResponse.json({ state: "in_place" });
    }),
  );
  await renderWithApp(<FileBlock o={object(OLD, "not_found")} owner />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: ru.docs.file.choose }));
  await user.type(screen.getByLabelText(ru.docs.path), "/wrong.pdf{Enter}");
  await screen.findByText(ru.docs.file.other);
  await user.click(screen.getByRole("button", { name: ru.docs.file.choose }));
  const path = screen.getByLabelText(ru.docs.path);
  expect(path).toHaveValue("/wrong.pdf");
  await user.clear(path);
  await user.type(path, "/right.pdf{Enter}");
  await waitFor(() => expect(path).not.toBeInTheDocument());
  expect(screen.queryByText(ru.docs.file.other)).toBeNull();
  expect(places).toEqual([{ paths: ["/wrong.pdf"] }, { paths: ["/right.pdf"] }]);
  expect(sent).toEqual([]);
});

test("«Это другой файл»: «Ещё файл» adds that very file to the card and counts its quotes", async () => {
  const sent = way(added, { found: 5, total: 6 });
  const missing = { ...object(OLD, "not_found"), original_name: "статья.pdf" };
  await renderWithApp(<FileBlock o={missing} owner />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: ru.docs.file.choose }));
  await user.type(screen.getByLabelText(ru.docs.path), "/home/me/ветер.pdf");
  await user.click(screen.getByRole("button", { name: ru.docs.file.do.locate }));
  const line = (await screen.findByText(ru.docs.file.other)).parentElement as HTMLElement;
  expect(screen.queryByText(ru.docs.file.missing)).toBeNull();
  expect(within(line).getByRole("button", { name: ru.docs.file.choose })).toBeVisible();
  expect(screen.queryByRole("button", { name: ru.docs.file.do.find })).toBeNull();
  await user.click(within(line).getByRole("button", { name: ANOTHER }));
  const result = await screen.findByRole("status");
  expect(result.textContent).toBe("Добавлен другой файл «ветер.pdf». Цитаты: 5 из 6");
  expect(screen.getByRole("button", { name: "статья.pdf" })).toBeVisible();
  expect(result.previousElementSibling).toHaveTextContent(ru.docs.file.missing);
  expect(screen.getByRole("button", { name: ru.docs.file.choose })).toBeVisible();
  expect(screen.getByRole("button", { name: ru.docs.file.do.find })).toBeVisible();
  expect(screen.queryByText("Добавлено: 1")).toBeNull();
  expect(screen.queryByText(ru.docs.file.other)).toBeNull();
  expect(screen.queryByRole("button", { name: ANOTHER })).toBeNull();
  expect(sent).toEqual([{ paths: ["/home/me/ветер.pdf"] }, { object: FILE, version: 1 }]);
  await user.click(screen.getByRole("button", { name: ru.docs.file.do.find }));
  expect(result).not.toBeInTheDocument();
});

test("the selected name stays next to its count and the card names the same object and version", async () => {
  const sent = way(added, { found: 0, total: 6 });
  const missing = { ...object(OLD, "not_found"), logical_paths: ["/private/ветер.pdf"] };
  server.use(
    record([
      { object: OLD, object_version: 1, object_name: "ветер.pdf", verdict: null },
      { object: FILE, object_version: 2, object_name: "wrong-version.pdf", verdict: null },
      { object: FILE, object_version: 1, object_name: "quote.pdf", quote: "private", verdict: null },
      { object: FILE, object_version: 1, object_name: "C:\\private\\edition.pdf", verdict: null },
    ]),
  );
  await renderWithApp(<FileBlock o={missing} owner />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: ru.docs.file.choose }));
  await user.type(screen.getByLabelText(ru.docs.path), "/private/ветер.pdf{Enter}");
  await user.click(await screen.findByRole("button", { name: ANOTHER }));
  await screen.findByText("edition.pdf");
  const line = screen.getByRole("status");
  expect(line).toHaveTextContent("Добавлен другой файл «ветер.pdf». Цитаты: 0 из 6");
  expect(line).toHaveTextContent("В карточке он называется «edition.pdf»");
  expect(line).not.toHaveTextContent(/private|wrong-version|quote\.pdf/);
  expect(screen.getByRole("button", { name: "ветер.pdf" }).outerHTML).not.toContain("private");
  expect(screen.getByText(ru.docs.file.missing)).toBeVisible();
  expect(sent).toEqual([{ paths: ["/private/ветер.pdf"] }, { object: FILE, version: 1 }]);
});

test("a failed reread leaves only the selection and this comparison, never a cached alias", async () => {
  const result = { ...attachment, added: true, quotes: { found: 5, total: 6 } };
  server.use(record([{ object: FILE, object_version: 1, object_name: "earlier.pdf", verdict: null }]));
  const { client } = await renderWithApp(<AttachmentResult result={result} missing={OLD} />);
  await screen.findByText("earlier.pdf");
  server.use(http.get("/api/v1/records/:ref", () => refused("not_found")));
  await client.invalidateQueries({ queryKey: ["record"] });
  await waitFor(() => expect(screen.queryByText("earlier.pdf")).toBeNull());
  expect(screen.getByRole("status")).toHaveTextContent("Добавлен другой файл «ветер.pdf». Цитаты: 5 из 6");
});

test("a file already on the card is not announced as added", async () => {
  await renderWithApp(<AttachmentResult result={{ ...attachment, added: false }} missing={OLD} />);
  expect((await screen.findByRole("status")).textContent).toBe("Другой файл «ветер.pdf» уже в карточке");
});

test("the selected copy and the only earlier source of an attached object keep their versions", async () => {
  const result = {
    ...attachment,
    added: false,
    name: "/private/renamed.pdf",
    version: 2,
    quotes: { found: 0, total: 6 },
  };
  server.use(
    record([
      { object: OLD, object_version: 1, object_name: "missing.pdf", verdict: null },
      { object: FILE, object_version: 2, object_name: "quoted.pdf", quote: "words", verdict: null },
      { object: `obj:${FILE}`, object_version: 1, object_name: "/private/edition.pdf", verdict: null },
    ]),
  );
  await renderWithApp(<AttachmentResult result={result} missing={OLD} />);
  await screen.findByText("edition.pdf");
  const line = screen.getByRole("status");
  expect(line).toHaveTextContent("Выбран другой файл «renamed.pdf», версия 2. Цитаты: 0 из 6");
  expect(line).toHaveTextContent("В записи уже есть «edition.pdf», версия 1");
  expect(line).not.toHaveTextContent(/private|quoted|missing|Добавлен/);
});

test.each([
  ["ru", OLD, "Выбран другой файл «report.pdf», версия 2", "В записи уже есть «report.pdf», версия 1"],
  ["ru", FILE, "Выбран «report.pdf», версия 2", "В записи уже есть «report.pdf», версия 1"],
  [
    "en",
    OLD,
    "Selected a different file, “report.pdf”, version 2",
    "Already listed as “report.pdf”, version 1",
  ],
  ["en", FILE, "Selected “report.pdf”, version 2", "Already listed as “report.pdf”, version 1"],
])("matching names in %s keep object and version distinct for %s", async (lang, missing, chosen, saved) => {
  const result = { ...attachment, added: false, name: "/picked/report.pdf", version: 2 };
  server.use(
    record([
      { object: OLD, object_version: 1, object_name: "/missing/report.pdf", verdict: null },
      { object: FILE, object_version: 1, object_name: "C:\\recorded\\report.pdf", verdict: null },
    ]),
  );
  await i18n.changeLanguage(lang);
  try {
    await renderWithApp(<AttachmentResult result={result} missing={`obj:${missing}`} />);
    const line = screen.getByRole("status");
    await waitFor(() => expect(line).toHaveTextContent(saved));
    expect(line).toHaveTextContent(chosen);
    expect(line).not.toHaveTextContent(/picked|missing|recorded|Цитаты|Quotes/);
  } finally {
    await i18n.changeLanguage("ru");
  }
});

test("the source version stays visible even when the record has no object name", async () => {
  const result = { ...attachment, added: false, version: 2 };
  server.use(record([{ object: FILE, object_version: 1, verdict: null }]));
  await renderWithApp(<AttachmentResult result={result} missing={OLD} />);
  expect(await screen.findByText("В записи уже есть версия 1")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Выбран другой файл «ветер.pdf», версия 2");
});

test.each([true, false])("prefer an exact source and avoid guessing, added=%s", async (added) => {
  const result = { ...attachment, added, version: 2 };
  const earlier = { object: FILE, object_version: 1, object_name: "earlier.pdf", verdict: null };
  const later = { ...earlier, object_version: 3, object_name: "later.pdf" };
  server.use(record([earlier, { ...earlier, object_version: 2, object_name: "exact.pdf" }]));
  const { client } = await renderWithApp(<AttachmentResult result={result} missing={OLD} />);
  await screen.findByText("exact.pdf");
  server.use(record(added ? [earlier] : [earlier, later]));
  await client.invalidateQueries({ queryKey: ["record"] });
  await waitFor(() => expect(screen.queryByText("exact.pdf")).toBeNull());
  const line = screen.getByRole("status");
  expect(line).toHaveTextContent(attachment.name);
  expect(line).not.toHaveTextContent(/earlier|later/);
});

test("a file already on the card keeps its own quote count when supplied", async () => {
  const result = { ...attachment, added: false, quotes: { found: 5, total: 6 } };
  await renderWithApp(<AttachmentResult result={result} />);
  expect(screen.getByRole("status")).toHaveTextContent("Файл «ветер.pdf» уже в карточке. Цитаты: 5 из 6");
});

test("the full name can be cut independently of the quote count", async () => {
  const name = `${"WindLoad".repeat(20)}.pdf`;
  const result = { ...attachment, name, added: true, quotes: { found: 0, total: 6 } };
  await renderWithApp(<AttachmentResult result={result} />);
  const line = await screen.findByRole("status");
  expect(line.textContent).toBe(`Добавлен «${name}». Цитаты: 0 из 6`);
  expect(within(line).getByText(name)).toHaveAttribute("data-tip", "");
});

test("in the app the ticket of «Указать» serves «Ещё файл»; an old one opens the dialog again", async () => {
  const sent = way((body) =>
    (body as { ticket?: string }).ticket === FIRST ? refused("ticket_unavailable") : added(),
  );
  const invoke = vi.fn().mockResolvedValueOnce(FIRST).mockResolvedValueOnce(SECOND);
  (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  await renderWithApp(<FileBlock o={object(OLD, "not_found")} owner />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: ru.docs.file.choose }));
  const line = (await screen.findByText(ru.docs.file.other)).parentElement as HTMLElement;
  await user.click(within(line).getByRole("button", { name: ANOTHER }));
  expect(screen.queryByLabelText(ru.docs.path)).toBeNull();
  expect(await within(line).findByText("Выбор устарел. Выберите снова.")).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledTimes(1);
  await user.click(within(line).getByRole("button", { name: ANOTHER }));
  expect((await screen.findByRole("status")).textContent).toBe("Добавлен другой файл «ветер.pdf»");
  expect(screen.getByRole("status").textContent).not.toContain(SECOND);
  expect(screen.queryByText(/Цитаты/)).toBeNull();
  expect(screen.getByRole("button", { name: ru.docs.file.do.find })).toBeVisible();
  expect(invoke).toHaveBeenLastCalledWith("pick_documents", { kind: "file" });
  expect(sent).toEqual([{ ticket: FIRST }, { ticket: SECOND }, { object: FILE, version: 1 }]);
});

test("a refused save of the text of the card: the file does not join it past that save", async () => {
  const sent = way();
  const saves = waitingSave(`atm:${CARD}`, true);
  await renderWithApp(<AnotherFile card={CARD} known={{ paths: ["/home/me/ветер.pdf"] }} />);
  await userEvent.click(await screen.findByRole("button", { name: ANOTHER }));
  expect(await screen.findByText("Не записалось")).toBeInTheDocument();
  expect(saves).toHaveLength(1);
  expect(sent).toEqual([{ paths: ["/home/me/ветер.pdf"] }]);
});
