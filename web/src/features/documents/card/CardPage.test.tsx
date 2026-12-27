import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import views from "../../../mocks/fixtures/records-b.json";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { RecordPage } from "../../record/RecordPage";
import ru from "../i18n/ru.json";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const B = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000b1";

test("a card joined into another leads to the card that stays, with no error", async () => {
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: B,
        status: "superseded",
        sources: [],
        payload: { kind: "document", label: { ru: "Ветровые нагрузки" }, bib: { type: "article-journal" } },
        merge: {
          into: {
            id: null,
            ref: A3,
            label: "Ветровые нагрузки на здания",
            auto: true,
            at: "2026-12-20T10:00:00Z",
            agent: "person:ann",
            undoable: true,
            why: null,
          },
          merged: [],
        },
      }),
    ),
    http.get(`/api/v1/documents/${B.slice(4)}`, () =>
      HttpResponse.json({ code: "not_found", title: "no such document" }, { status: 404 }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={B} view="human" />, `/atom/${B}`);
  expect(await screen.findByRole("link", { name: "Ветровые нагрузки на здания" })).toBeInTheDocument();
  expect(screen.getByText(/Объединено в запись:/)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

const FILE = "0193b7c2-5e1a-7d40-9f2e-0000000000f9";

/** A card read from Zotero by «Прочитать» only: no file of its own yet, a highlight that came with the reading. */
function unreadCard(answers: { trash: boolean; refused?: string }) {
  const asked: string[] = [];
  let read = false;
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: B,
        sources: [],
        payload: {
          kind: "document",
          label: { ru: "Отчёт 17/2024" },
          bib: { type: "report", title: "Отчёт 17/2024" },
        },
      }),
    ),
    http.get(`/api/v1/documents/${B.slice(4)}`, () =>
      HttpResponse.json({
        id: B.slice(4),
        card: B.slice(4),
        revision: "0193b7c2-5e1a-7d40-9f2e-0000000000b2",
        label: "Отчёт 17/2024",
        type: "report",
        status: "draft",
        bib: { type: "report", title: "Отчёт 17/2024" },
        bib_en: null,
        bib_by: { title: "zotero" },
        records: 0,
        proposals: 0,
        files: read
          ? [
              {
                object: FILE,
                version: 1,
                name: "otchet.pdf",
                kind: "file",
                size: 10,
                pages: null,
                digest: `sha256:${"a".repeat(64)}`,
                state: "in_place",
              },
            ]
          : [],
        zotero: { library: "user", item: "R2S3T4U5", trash: answers.trash },
        unread: !read,
      }),
    ),
    http.get(`/api/v1/documents/${B.slice(4)}/highlights`, () =>
      HttpResponse.json({
        failed: false,
        highlights: [
          {
            id: "z.user.H2J3K4L5",
            text: "потери достигают трети",
            page: 2,
            page_label: "34",
            comment: null,
            color: null,
            author: null,
            record: null,
            can: true,
          },
        ],
      }),
    ),
    http.get(`/api/v1/objects/${FILE}`, () =>
      HttpResponse.json({
        id: FILE,
        kind: "file",
        original_name: "otchet.pdf",
        versions: [
          {
            n: 1,
            digest: `sha256:${"a".repeat(64)}`,
            size: 10,
            recorded_at: "2026-12-21T10:00:00Z",
            cited_by: 0,
            state: "in_place",
          },
        ],
        cited_by: [],
        logical_paths: [],
      }),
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

test("a file of Zotero not read yet stands «В Zotero», opens by «Открыть», and its highlights are there", async () => {
  const tab = { location: { href: "" }, close: vi.fn() };
  const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  const asked = unreadCard({ trash: false });
  await renderWithApp(<RecordPage recordRef={B} view="human" />, `/atom/${B}`);
  const file = await screen.findByRole("region", { name: ru.docs.file.title });
  expect(within(file).getByRole("link", { name: "В Zotero" })).toHaveAttribute(
    "href",
    "zotero://select/library/items/R2S3T4U5",
  );
  expect(screen.getAllByRole("link", { name: "В Zotero" })).toHaveLength(1);
  expect(await screen.findByText("потери достигают трети")).toBeInTheDocument();
  expect(asked).toEqual([]);
  await userEvent.click(within(file).getByRole("button", { name: ru.docs.file.do.open }));
  await waitFor(() => expect(tab.location.href).toContain(`/objects/${FILE}/versions/1/content`));
  expect(asked).toEqual([`read ${B.slice(4)}`]);
  // the card has its file now: the usual block «Файл» with its own «Открыть»
  expect(await screen.findByRole("link", { name: ru.docs.file.do.open })).toBeInTheDocument();
  opened.mockRestore();
});

test("a file of Zotero not read yet: a refusal is named, in the trash «Хранить копию» reads and keeps it", async () => {
  const tab = { location: { href: "" }, close: vi.fn() };
  const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  const refused = unreadCard({ trash: true, refused: "zotero_closed" });
  const { unmount } = await renderWithApp(<RecordPage recordRef={B} view="human" />, `/atom/${B}`);
  await userEvent.click(await screen.findByRole("button", { name: ru.docs.file.do.open }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Zotero закрыт.");
  expect(tab.close).toHaveBeenCalled();
  expect(refused).toEqual([`read ${B.slice(4)}`]);
  unmount();
  opened.mockRestore();

  const asked = unreadCard({ trash: true });
  await renderWithApp(<RecordPage recordRef={B} view="human" />, `/atom/${B}`);
  expect(await screen.findByText("В корзине Zotero.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.docs.file.do.keep }));
  await waitFor(() => expect(asked).toEqual([`read ${B.slice(4)}`, "copy"]));
});
