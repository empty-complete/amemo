import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { SETTINGS } from "../zotero/view";
import { CardAction } from "./CardAction";
import { DocumentRow, rowState } from "./DocumentRow";
import { Fill } from "./Fill";
import { SelectionBar } from "./SelectionBar";
import type { DocumentRowData } from "./useDocuments";

afterEach(() => resetQueue());

const row = (n: number, more: Partial<DocumentRowData> = {}): DocumentRowData => ({
  id: `0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`,
  card: `0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`,
  object: null,
  version: null,
  label: `Документ ${n}`,
  name: null,
  type: "document",
  author: null,
  year: null,
  status: "checked",
  state: "in_place",
  kind: "file",
  size: null,
  pages: null,
  records: 0,
  proposals: 0,
  digest: null,
  ...more,
});

test("a row gives one state, in order of urgency", () => {
  const doc = row(1, { state: "not_found", retracted: true, changed: true, scan: true });
  expect(rowState(doc)).toBe("retracted");
  expect(rowState({ ...doc, retracted: false })).toBe("not_found");
  expect(rowState(row(2, { state: "no_place", changed: true }))).toBe("no_place");
  expect(rowState(row(3, { card: null, scan: true }))).toBe("scans");
});

test("the author can shorten independently of the year beside a retraction", async () => {
  const doc = row(1, { author: "Александров", year: "2019", retracted: true, records: 8 });
  await renderWithApp(<DocumentRow doc={doc} chosen={false} selecting={false} onChoose={() => {}} />);
  expect(screen.getByText("Александров")).toHaveAttribute("data-tip");
  expect(screen.getByText(", 2019")).toHaveClass("docs-row__year");
  expect(screen.getByText("Отозвана")).toBeVisible();
});

test("a cited held row keeps a single record count", async () => {
  const doc = row(1, { state: "no_place", records: 14 });
  await renderWithApp(<DocumentRow doc={doc} chosen={false} selecting={false} onChoose={() => {}} />);
  expect(screen.getAllByText("14 записей")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Удалить" })).toBeNull();
});

test("only an enabled manager offers to send selected cards to Zotero", async () => {
  const settings = {
    enabled: true,
    picked: [],
    whole: false,
    notes: false,
    read_at: null,
    groups: [],
    job: null,
  };
  server.use(http.get("*/api/v1/zotero", () => HttpResponse.json(settings)));
  const user = userEvent.setup();
  const { client } = await renderWithApp(<SelectionBar rows={[row(1)]} done={() => {}} clear={() => {}} />);
  await waitFor(() => expect(client.getQueryData(SETTINGS)).toEqual(settings));
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  await waitFor(() => expect(screen.getByRole("menuitem", { name: "Отправить в Zotero…" })).toBeEnabled());
  expect(screen.queryByRole("menuitem", { name: "Верно" })).toBeNull();
});

test("export counts only cards and reports excluded rows and missing paths", async () => {
  localStorage.clear();
  URL.createObjectURL = () => "blob:export";
  URL.revokeObjectURL = () => {};
  const rows = [row(1), row(2, { card: null }), row(3)];
  const requests: unknown[] = [];
  server.use(
    http.post("*/api/v1/references/export", async ({ request }) => {
      requests.push(await request.json());
      const file = { count: 1, name: "works.bib", mime: "text/plain", text: "one" };
      return HttpResponse.json({ ...file, left: ["gone"], no_path: 1 });
    }),
  );
  await renderWithApp(
    <>
      <SelectionBar rows={rows} done={() => {}} clear={() => {}} />
      <UndoToasts />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Ещё" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Экспорт…" }));
  expect(await screen.findByText("Выбранные, 2")).toBeVisible();
  await userEvent.click(screen.getByRole("switch", { name: "Пути к файлам" }));
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText(/Сохранён documents\.bib · Не вошли 2 · Без пути 1/)).toBeVisible();
  expect(requests).toMatchObject([{ source: { refs: [`atm:${row(1).id}`, `atm:${row(3).id}`] } }]);
});

test("the service decides whether a cited selection can be removed", async () => {
  const rows = [row(1, { records: 3 }), row(2, { records: 1 })];
  const calls: unknown[] = [];
  server.use(
    http.post("*/api/v1/documents/remove", async ({ request }) => {
      calls.push(await request.json());
      return problem(409, "Cited", "", "document_cited");
    }),
  );
  await renderWithApp(
    <>
      <SelectionBar rows={rows} done={() => {}} clear={() => {}} />
      <UndoToasts />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Убрать из списка" }));
  expect(await screen.findByText("Не убрано: на них ссылаются записи")).toBeVisible();
  expect(calls).toEqual([{ ids: [row(1).id, row(2).id] }]);
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
});

test("a cloud card stays and does not block removing another card", async () => {
  const calls: unknown[] = [];
  const rows = [row(1, { cloud: true }), row(2)];
  server.use(
    http.post("*/api/v1/documents/remove", async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json({ removed: 1, kept: { files: 1, copies: 0, waiting: 0 } });
    }),
  );
  await renderWithApp(
    <>
      <DocumentRow doc={row(1, { cloud: true })} chosen selecting onChoose={() => {}} />
      <SelectionBar rows={rows} done={() => {}} clear={() => {}} />
      <UndoToasts />
    </>,
  );
  const cloud = screen.getByRole("img", { name: "В облачном кристалле" });
  expect(cloud).toHaveAttribute("data-tip", "В облачном кристалле");
  expect(cloud).not.toHaveAttribute("title");
  await userEvent.click(screen.getByRole("button", { name: "Убрать из списка" }));
  expect(await screen.findByText(/В облачном кристалле осталось 1/)).toHaveTextContent("Убран 1 документ");
  expect(calls).toEqual([{ ids: [row(2).id] }]);
});

test("undo skips held and Zotero files and continues after a path disappears", async () => {
  const tried: string[] = [];
  const rows = ["in_place", "no_place", "in_zotero", "in_place"].map((state, i) =>
    row(i, { state: state as DocumentRowData["state"], object: row(i).id, version: 1 }),
  );
  server.use(
    http.post("*/api/v1/objects/:id/versions/1/copy", () => HttpResponse.json({ state: "copy" })),
    http.delete("*/api/v1/objects/:id/versions/1/copy", ({ params }) => {
      tried.push(String(params.id));
      return tried.length === 1 ? problem(409, "Gone") : HttpResponse.json({ state: null });
    }),
  );
  await renderWithApp(
    <>
      <SelectionBar rows={rows} done={() => {}} clear={() => {}} />
      <UndoToasts />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Ещё" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Хранить копию" }));
  await userEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(tried).toEqual([row(0).id, row(3).id]));
});

test("planning a fill names both destinations and cancellation sends nothing", async () => {
  const requests: unknown[] = [];
  const cards = [row(1).id];
  server.use(
    http.post("*/api/v1/documents/lookup", async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ cards: 1, recipients: [{ to: "doi", count: 1 }] });
    }),
    http.post("*/api/v1/documents/fill", async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ files: 1, plan: "first" });
    }),
  );
  const close = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(<CardAction cards={cards} action="fill" close={close} done={() => {}} />);
  expect(await screen.findByText(/doi\.org/)).toBeInTheDocument();
  expect(screen.getByText("1 карточка. Возьмём первый файл.")).toBeVisible();
  expect(screen.getByText(/только доступный текст первых двух страниц и последней/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(close).toHaveBeenCalledOnce();
  expect(requests).toEqual([{ cards }, { cards, preview: true }]);
});

test.each(["list", "card"])("the %s stops when the displayed plan changes", async (from) => {
  const cards = from === "list" ? [row(1).id, row(2).id] : [row(1).id];
  const requests: unknown[] = [];
  const close = vi.fn();
  server.use(
    http.post("*/api/v1/documents/lookup", async ({ request }) => {
      if (((await request.json()) as { search?: boolean }).search) requests.push("lookup");
      return HttpResponse.json({ cards: cards.length, recipients: [{ to: "doi", count: 1 }] });
    }),
    http.post("*/api/v1/documents/fill", async ({ request }) => {
      const body = (await request.json()) as { ask?: boolean };
      requests.push(body);
      return body.ask
        ? problem(409, "Changed", "", "fill_changed")
        : HttpResponse.json({ files: 1, plan: "first" });
    }),
  );
  const { client } = await renderWithApp(
    from === "list" ? (
      <CardAction cards={cards} action="fill" close={close} done={() => {}} />
    ) : (
      <Fill cards={cards} onClose={close} />
    ),
  );
  expect(await screen.findByText("1 карточка. Возьмём первый файл.")).toBeVisible();
  await client.invalidateQueries();
  const button = screen.getByRole("button", { name: "Заполнить" });
  await userEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("Откройте окно заполнения заново");
  expect(button).toBeDisabled();
  expect(close).not.toHaveBeenCalled();
  expect(requests).toEqual([
    { cards, preview: true },
    { cards, ask: true, plan: "first" },
  ]);
});

test("the fill window cannot fall back to an unmarked ask", async () => {
  const calls: unknown[] = [];
  server.use(
    http.post("*/api/v1/documents/fill", async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json({ files: 1 });
    }),
  );
  const cards = [row(1).id];
  await renderWithApp(<Fill cards={cards} onClose={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Откройте окно заполнения заново");
  expect(screen.getByRole("button", { name: "Заполнить" })).toBeDisabled();
  expect(calls).toEqual([{ cards, preview: true }]);
});

test.each([
  [3, "3 карточки"],
  [11, "11 карточек"],
  [21, "21 карточка"],
] as const)(
  "the fill plan counts %i cards with a file, even in a larger selection",
  async (files, phrase) => {
    const cards = Array.from({ length: files + 1 }, (_, i) => row(i).id);
    server.use(
      http.post("*/api/v1/documents/lookup", () =>
        HttpResponse.json({ cards: cards.length, recipients: [] }),
      ),
      http.post("*/api/v1/documents/fill", () => HttpResponse.json({ files, plan: "first" })),
    );
    await renderWithApp(<CardAction cards={cards} action="fill" close={() => {}} done={() => {}} />);
    expect(await screen.findByText(`${phrase}. Из каждой возьмём первый файл.`)).toBeVisible();
    expect(screen.getByText(/Если номер последней неизвестен, ограничимся первыми двумя/)).toBeVisible();
    expect(screen.getByText(/Файлы без текста на этих страницах пропустим/)).toBeVisible();
  },
);

test("the English plan explains missing text and the last page of each file", async () => {
  const cards = [row(1).id, row(2).id, row(3).id];
  server.use(
    http.post("*/api/v1/documents/lookup", () => HttpResponse.json({ cards: 3, recipients: [] })),
    http.post("*/api/v1/documents/fill", () => HttpResponse.json({ files: 2, plan: "first" })),
  );
  await i18n.changeLanguage("en");
  try {
    await renderWithApp(<CardAction cards={cards} action="fill" close={() => {}} done={() => {}} />);
    expect(await screen.findByText("2 cards. We’ll use the first file on each card.")).toBeVisible();
    expect(screen.getByText(/only the available text from each file’s first two pages/)).toBeVisible();
    expect(screen.getByText(/If the last page number is unknown/)).toBeVisible();
    expect(screen.getByText(/skip files with no text on those pages/)).toBeVisible();
  } finally {
    await i18n.changeLanguage("ru");
  }
});

test.each([41, 500])("catalogue lookup still takes %i cards without sending pages", async (count) => {
  const calls: unknown[] = [];
  const cards = Array.from({ length: count }, (_, i) => row(i).id);
  server.use(
    http.post("*/api/v1/documents/fill", () => {
      calls.push("fill");
      return HttpResponse.json({ files: count });
    }),
    http.post("*/api/v1/documents/lookup", async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json({ cards: count, recipients: [{ to: "doi", count }] });
    }),
  );
  const done = vi.fn();
  await renderWithApp(
    <>
      <CardAction cards={cards} action="fill" close={() => {}} done={done} />
      <UndoToasts />
    </>,
  );
  expect(await screen.findByText(/doi\.org/)).toBeVisible();
  expect(screen.getByText("Каталист читает до 40 карточек за раз.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Заполнить" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  const what = count === 41 ? "41 карточку" : "500 карточек";
  expect(await screen.findByText(`Ищем ${what} в каталогах`)).toBeInTheDocument();
  expect(calls).toEqual([{ cards }, { cards, search: true }]);
});

test("when catalogues fail only the lookup is retried", async () => {
  const calls: string[] = [];
  server.use(
    http.post("*/api/v1/documents/fill", async ({ request }) => {
      if (((await request.json()) as { ask?: boolean }).ask) calls.push("fill");
      return HttpResponse.json({ files: 1, plan: "first" });
    }),
    http.post("*/api/v1/documents/lookup", async ({ request }) => {
      if (((await request.json()) as { search?: boolean }).search) {
        calls.push("lookup");
        if (calls.length === 2) return problem(503, "Busy", "", "lookup_busy");
        return HttpResponse.json({ cards: 2, recipients: [] });
      }
      return HttpResponse.json({ cards: 2, recipients: [{ to: "doi", count: 1 }] });
    }),
  );
  const cards = [row(1).id, row(2).id];
  await renderWithApp(<CardAction cards={cards} action="fill" close={() => {}} done={() => {}} />);
  await screen.findByText(/doi\.org/);
  await userEvent.click(screen.getByRole("button", { name: "Заполнить" }));
  await screen.findByRole("alert");
  expect(screen.getByText("Каталист заполняет 1 карточку")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(calls).toEqual(["fill", "lookup", "lookup"]));
});
