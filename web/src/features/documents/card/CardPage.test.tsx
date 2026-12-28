import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import views from "../../../mocks/fixtures/records-b.json";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { RecordPage } from "../../record/RecordPage";
import { resetQueue } from "../../write/submitQueue";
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
  await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  expect(await screen.findByRole("link", { name: "Ветровые нагрузки на здания" })).toBeInTheDocument();
  expect(screen.getByText(/^Объединена с/)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("the open card stays when the spare card of a file joins it and leaves its name", async () => {
  let aliases: string[] = [];
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: B,
        sources: [],
        payload: {
          kind: "document",
          label: { ru: "Отчёт" },
          bib: { type: "report", title: "Отчёт" },
          aliases,
        },
      }),
    ),
    http.get(`/api/v1/documents/${B.slice(4)}`, () =>
      HttpResponse.json({
        id: B.slice(4),
        card: B.slice(4),
        revision: "0193b7c2-5e1a-7d40-9f2e-0000000000b2",
        label: "Отчёт",
        type: "report",
        status: "draft",
        bib: { type: "report", title: "Отчёт" },
        bib_en: null,
        bib_by: {},
        records: 0,
        proposals: 0,
        files: [],
        zotero: null,
        unread: false,
      }),
    ),
  );
  const { client } = await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  const title = await screen.findByRole("heading", { level: 1, name: "Отчёт" });
  aliases = ["Скан отчёта"];
  await client.invalidateQueries();
  await waitFor(() => expect(JSON.stringify(client.getQueriesData({}))).toContain("Скан отчёта"));
  // the same screen, not another one: what it answered to a press is still there
  expect(title).toBeInTheDocument();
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
  await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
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
  const { unmount } = await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  await userEvent.click(await screen.findByRole("button", { name: ru.docs.file.do.open }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Zotero закрыт.");
  expect(tab.close).toHaveBeenCalled();
  expect(refused).toEqual([`read ${B.slice(4)}`]);
  unmount();
  opened.mockRestore();

  const asked = unreadCard({ trash: true });
  await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  expect(await screen.findByText("В корзине Zotero.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: ru.docs.file.do.keep }));
  await waitFor(() => expect(asked).toEqual([`read ${B.slice(4)}`, "copy"]));
});

const REASON = "Укажите источник записи";
/** A document with a text and a bibliography: its card stands under the note. The service keeps what is written. */
function noteCard(refuse = false) {
  const sent: { base_revision?: number; payload: Record<string, unknown> }[] = [];
  const now = {
    revision: 1,
    payload: {
      kind: "document",
      label: { ru: "Отчёт" },
      body: { ru: "Текст отчёта." },
      bib: { type: "report", publisher: "Наука" },
    } as Record<string, unknown>,
  };
  server.use(
    http.get("/api/v1/records/:ref", () => HttpResponse.json({ ...views[A3], ref: B, sources: [], ...now })),
    http.get(`/api/v1/documents/${B.slice(4)}`, () =>
      HttpResponse.json({
        id: B.slice(4),
        card: B.slice(4),
        revision: "0193b7c2-5e1a-7d40-9f2e-0000000000b2",
        label: "Отчёт",
        type: "report",
        status: "draft",
        bib: now.payload.bib,
        bib_en: null,
        bib_by: {},
        records: 0,
        proposals: 0,
        files: [],
        zotero: null,
        unread: false,
      }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: typeof sent };
      sent.push(...proposals);
      if (refuse) {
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
        records: [{ ref: B, record_id: B.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  return { sent, now };
}

/** «Править» of the bibliography under the note: the pencil of the page is named the same. */
const editCard = async () =>
  within(await screen.findByRole("region", { name: ru.docs.card.reference })).getByRole("button", {
    name: ru.docs.card.do.edit,
  });

/** The title of the note is changed and «Готово» is pressed; the card is opened within the time to undo. */
async function noteThenCard() {
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  await user.click((await screen.findAllByRole("button", { name: "Править" }))[0] as HTMLElement);
  const heading = await screen.findByRole("textbox", { name: "Заголовок" });
  await user.clear(heading);
  await user.type(heading, "Отчёт за год");
  await user.click(screen.getByRole("button", { name: "Готово" }));
  await user.click(await editCard());
  await user.type(screen.getByLabelText("Название"), "Отчёт 17");
  return user;
}
const save = () => screen.getByRole("button", { name: ru.docs.card.do.save });
afterEach(() => {
  resetQueue();
  window.localStorage.clear();
});

test("a card under a note goes after the save of its text that still waits, over its revision", async () => {
  const { sent } = noteCard();
  const user = await noteThenCard();
  expect(sent).toEqual([]);
  await user.click(save());
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toMatchObject({ base_revision: 1, payload: { label: { ru: "Отчёт за год" } } });
  expect(sent[1]).toMatchObject({
    base_revision: 2,
    payload: { label: { ru: "Отчёт за год" }, bib: { publisher: "Наука", title: "Отчёт 17" } },
  });
});

test("a bibliography another changed meanwhile is not written over: the next press joins them", async () => {
  const { sent, now } = noteCard();
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  await user.click(await editCard());
  await user.type(screen.getByLabelText("Название"), "Отчёт 17");
  now.revision = 2;
  now.payload = { ...now.payload, bib: { type: "report", publisher: "Техника" } };
  await user.click(save());
  expect(await screen.findByText("Запись уже изменилась: запишите снова")).toBeVisible();
  expect(sent).toEqual([]);
  expect(screen.getByLabelText("Название")).toHaveValue("Отчёт 17");
  await waitFor(() => expect(screen.getByLabelText("Организация")).toHaveValue("Техника"));
  await user.click(save());
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    base_revision: 2,
    payload: { bib: { publisher: "Техника", title: "Отчёт 17" } },
  });
});

test("a refused save of the note stops the card: its form stays, the refused text waits over the note", async () => {
  const { sent } = noteCard(true);
  const user = await noteThenCard();
  await user.click(save());
  expect((await screen.findAllByText("Не записалось, текст у вас")).length).toBeGreaterThan(0);
  expect(sent).toHaveLength(1);
  expect(screen.getByLabelText("Название")).toHaveValue("Отчёт 17");
  await user.click(screen.getByRole("button", { name: ru.docs.card.do.cancel }));
  await user.click(await screen.findByRole("button", { name: "Исправить" }));
  expect(await screen.findByRole("textbox", { name: "Заголовок" })).toHaveValue("Отчёт за год");
  expect(screen.getByText(REASON)).toBeVisible();
});

/** A card without a year, as the lists of references name it «Нет года». */
function yearless() {
  const bib = { type: "report", title: "Отчёт" };
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json({
        ...views[A3],
        ref: B,
        sources: [],
        payload: { kind: "document", label: { ru: "Отчёт" }, bib },
      }),
    ),
    http.get(`/api/v1/documents/${B.slice(4)}`, () =>
      HttpResponse.json({
        id: B.slice(4),
        card: B.slice(4),
        revision: "0193b7c2-5e1a-7d40-9f2e-0000000000b2",
        label: "Отчёт",
        type: "report",
        status: "draft",
        bib,
        bib_en: null,
        bib_by: {},
        records: 0,
        proposals: 0,
        files: [],
        zotero: null,
        unread: false,
      }),
    ),
  );
}
const cancel = () => screen.getByRole("button", { name: ru.docs.card.do.cancel });

test("a list of references leads to the year a card lacks: the form is open, the cursor in it", async () => {
  yearless();
  const user = userEvent.setup();
  const { router } = await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}?field=issued`);
  expect(await screen.findByLabelText(ru.docs.field.issued)).toHaveFocus();
  // a closed form is not asked for any more: a reload shows the card
  await user.click(cancel());
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  expect(screen.queryByLabelText(ru.docs.field.issued)).toBeNull();
});

test("«Добавить» opens the form of the card that is already on the screen, each time", async () => {
  yearless();
  const user = userEvent.setup();
  const { router } = await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}`);
  await screen.findByRole("heading", { level: 1, name: "Отчёт" });
  // the second time after «Отмена»
  for (let press = 0; press < 2; press++) {
    expect(screen.queryByLabelText(ru.docs.field.issued)).toBeNull();
    await act(() => router.history.push(`/atom/${B}?field=issued`));
    await waitFor(() => expect(screen.getByLabelText(ru.docs.field.issued)).toHaveFocus());
    await user.click(cancel());
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  }
});

test("a save that ends after the person has left does not take them back to the card", async () => {
  yearless();
  let answer = () => {};
  const written = new Promise<void>((done) => {
    answer = done;
  });
  server.use(
    http.post("/api/v1/submit", async () => {
      await written;
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [{ ref: B, record_id: B.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  const user = userEvent.setup();
  const { router, client } = await renderWithApp(<RecordPage recordRef={B} />, `/atom/${B}?field=issued`);
  await user.type(await screen.findByLabelText(ru.docs.field.issued), "2024");
  await user.click(save());
  expect(client.isMutating()).toBe(1);
  await act(() => router.history.push("/drafts"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/drafts"));
  answer();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(router.history.location.pathname).toBe("/drafts");
});
