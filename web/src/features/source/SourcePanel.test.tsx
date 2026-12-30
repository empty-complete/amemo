import { screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { type ReactNode, useState } from "react";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SourcePage } from "../record/SourcePage";
import { SourcePanel, VerdictText } from "./SourcePanel";

type Source = components["schemas"]["SourceView"];

vi.mock("./PdfPage", () => ({ default: TestPdf }));

function TestPdf({ page, whenMarked }: { page: number; whenMarked?: ReactNode }) {
  const [marked, setMarked] = useState(false);
  return (
    <>
      <div data-page={page}>Страница PDF</div>
      <button type="button" onClick={() => setMarked(!marked)}>
        {marked ? "Следующая страница" : "Подсветить"}
      </button>
      {marked && whenMarked}
    </>
  );
}

const MANUAL = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";

const source = (over: Partial<Source>): Source => ({
  object: MANUAL,
  object_name: "Руководство_МС-1.pdf",
  object_kind: "file",
  object_version: 1,
  selectors: [{ type: "page", value: 2 }] as unknown as Source["selectors"],
  quote: "В-2 завышает влажность при обмерзании",
  verdict: "ok",
  ...over,
});

/** The cited file as the service answers it, by the states of its versions. */
const fileView = (...states: string[]) => ({
  id: MANUAL,
  kind: "file",
  original_name: "Руководство_МС-1.pdf",
  versions: states.map((state, i) => ({
    n: i + 1,
    digest: `sha256:${"ab"[i]?.repeat(64)}`,
    size: 400,
    recorded_at: "2026-12-21T10:00:00Z",
    cited_by: i ? 0 : 1,
    state,
  })),
  cited_by: [],
  logical_paths: [],
});

function NumberedSources() {
  const [active, setActive] = useState(1);
  const sources = [source({}), source({ selectors: [] })];
  return <SourcePanel sources={sources} active={active} onActive={setActive} />;
}

test("one mark slides beneath both source numbers in either direction", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("not_found"))));
  await renderWithApp(<NumberedSources />);
  const first = screen.getByRole("radio", { checked: false });
  const second = screen.getByRole("radio", { checked: true });
  expect(second).toHaveTextContent("2");
  const mark = second.parentElement?.firstElementChild;
  expect(mark).toHaveClass("chosen-mark");
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 20, 20));
  vi.spyOn(second, "getBoundingClientRect").mockReturnValue(new DOMRect(30, 0, 20, 20));
  await userEvent.click(first);
  expect(mark).toHaveStyle({ transform: "translate(10px, 0px)" });
  await userEvent.click(second);
  expect(mark).toHaveStyle({ transform: "translate(30px, 0px)" });
});

test("an absent file offers both ways to find it and keeps its quote, even with a witness", async () => {
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("not_found"))));
  await renderWithApp(
    <SourcePanel
      sources={[
        source({ verdict: "no_file", witness: { by: "author", name: "Анна", at: "2026-12-21T10:00:00Z" } }),
      ]}
      active={0}
      onActive={() => {}}
    />,
  );
  const choose = await screen.findByRole("button", { name: "Указать файл" });
  expect(choose).toBeVisible();
  expect(screen.getByRole("button", { name: "Найти" }).parentElement).toBe(choose.parentElement);
  expect(screen.getAllByText("Файл не найден")).toHaveLength(1);
  expect(screen.queryByText("Не сверено")).toBeNull();
  expect(screen.queryByText(/Анна/)).toBeNull();
  // the quote stands once, and nothing offers to open or download a file that is not here
  expect(screen.getAllByText("В-2 завышает влажность при обмерзании")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Страница источника" })).toBeInTheDocument();
  expect(screen.queryByText("Открыть файл")).toBeNull();
  expect(screen.queryByText("Скачать")).toBeNull();
  expect(document.querySelector('.status[data-tone="bad"]')).toBeNull();
});

test("a file that came after the check is opened and downloaded, whatever that check says", async () => {
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("in_place"))));
  await renderWithApp(
    <SourcePanel sources={[source({ verdict: "no_file" })]} active={0} onActive={() => {}} />,
  );
  expect(await screen.findByText("Скачать")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Текст страницы" })).toBeInTheDocument();
  expect(screen.queryByText(/стр\. файла 2/)).toBeNull();
  // the page below shows the file; the quote waits for its check
  expect(screen.queryByText("Файл не найден")).toBeNull();
  expect(screen.getByText("Не сверено")).toBeInTheDocument();
  expect(screen.getAllByText("В-2 завышает влажность при обмерзании")).toHaveLength(1);
});

test.each(["fuzzy", "moved"] as const)("the check opens the page it found (%s)", async (verdict) => {
  const s = source({ verdict, page: 5, anchor: "Слова на другой странице" });
  await renderWithApp(<SourcePage source={s} onTake={vi.fn()} />);
  expect(await screen.findByText("Страница PDF")).toHaveAttribute("data-page", "5");
});

test.each(["B4:C4", ""])("a replacement is offered only on the marked sheet (%s)", async (range) => {
  const { default: userEvent } = await import("@testing-library/user-event");
  const book = { ...fileView("copy"), sheets: ["Т-1", "В-2"] };
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(book)));
  const s = source({
    object_name: "Замеры.xlsx",
    verdict: "fuzzy",
    page: 2,
    anchor: "97 87",
    selectors: [
      { type: "sheet", value: "В-2" },
      ...(range ? [{ type: "range", value: range }] : []),
    ] as unknown as Source["selectors"],
  });
  const take = vi.fn();
  await renderWithApp(<SourcePage source={s} onTake={take} />);
  const button = await screen.findByRole("button", { name: "Взять эту цитату" });
  expect([...document.querySelectorAll("td[data-cited]")].map((c) => c.textContent)).toEqual(["97", "87"]);
  await userEvent.click(button);
  expect(take).toHaveBeenCalledWith(s, "В-2");
  await userEvent.click(screen.getByRole("tab", { name: "Т-1" }));
  await screen.findByRole("table", { name: "Лист Т-1" });
  expect(screen.queryByRole("button", { name: "Взять эту цитату" })).toBeNull();
});

test.each([
  { quote: "Нет таких слов", cells: ["99", "88"], missing: true },
  { quote: "97 87", cells: ["97", "87"], missing: false },
])("only a matching quote clears the warning on a cited range: $quote", async ({ quote, cells, missing }) => {
  const book = { ...fileView("copy"), sheets: ["В-2"] };
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(book)));
  const s = source({
    object_name: "Замеры.xlsx",
    verdict: "not_found",
    quote,
    selectors: [
      { type: "sheet", value: "В-2" },
      { type: "range", value: "B4:C4" },
    ] as unknown as Source["selectors"],
  });
  await renderWithApp(<SourcePage source={s} />);
  const table = await screen.findByRole("table", { name: "Лист В-2" });
  expect([...table.querySelectorAll("td[data-cited]")].map((cell) => cell.textContent)).toEqual(cells);
  if (missing) expect(screen.getByText("Цитаты нет")).toBeVisible();
  else expect(screen.queryByText("Цитаты нет")).toBeNull();
});

test("a moved quote opens its new sheet without marking its old range", async () => {
  const s = source({
    object: "0193b7c2-5e1a-7d40-9f2e-0000000000a2",
    object_name: "Замеры.xlsx",
    object_version: 2,
    verdict: "moved",
    page: 2,
    quote: "97 87",
    selectors: [
      { type: "sheet", value: "Т-1" },
      { type: "range", value: "B4:C4" },
    ] as unknown as Source["selectors"],
  });
  await renderWithApp(<SourcePage source={s} />);
  const table = await screen.findByRole("table", { name: "Лист В-2" });
  expect(table.querySelector("td[data-cited]")).toHaveTextContent("97");
});

test("a missing quote has a short verdict", async () => {
  await renderWithApp(<VerdictText verdict="not_found" />);
  expect(screen.getByText("Цитаты нет")).toBeInTheDocument();
});

test.each(["not_found", "by_locator"] as const)("a marked passage supersedes %s once", async (verdict) => {
  const quote = "Зимой здесь сильный ветер";
  const s = source({ object_name: "Погода.txt", quote, verdict });
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("in_place"))),
    http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages: [quote] })),
  );
  const { container } = await renderWithApp(<SourcePanel sources={[s]} active={0} onActive={() => {}} />);
  await waitFor(() => {
    expect(container.querySelector(".textfrag mark")).toHaveTextContent(quote);
    expect(screen.queryByText("Цитаты нет")).toBeNull();
  });
  expect(screen.getAllByText(quote)).toHaveLength(1);
});

function ChangingQuote() {
  const [quote, setQuote] = useState("Первый отрывок");
  return (
    <>
      <button type="button" onClick={() => setQuote("Новый отрывок")}>
        Сменить цитату
      </button>
      <SourcePanel sources={[source({ quote, verdict: "not_found" })]} active={0} onActive={() => {}} />
    </>
  );
}

test("turning a PDF page remembers a match until the quote changes", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("in_place"))));
  await renderWithApp(<ChangingQuote />);
  const mark = await screen.findByRole("button", { name: "Подсветить" });
  expect(screen.getByText("Цитаты нет")).toBeVisible();
  expect(screen.getByText("Первый отрывок")).toBeVisible();
  await userEvent.click(mark);
  expect(screen.queryByText("Цитаты нет")).toBeNull();
  expect(screen.queryByText("Первый отрывок")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Следующая страница" }));
  expect(screen.queryByText("Цитаты нет")).toBeNull();
  expect(screen.queryByText("Первый отрывок")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Сменить цитату" }));
  expect(screen.getByText("Цитаты нет")).toBeVisible();
  expect(screen.getByText("Новый отрывок")).toBeVisible();
});

test("a file without text reads «Только в файле», quietly", async () => {
  await renderWithApp(<VerdictText verdict="no_text" />);
  const state = screen.getByText("Только в файле");
  expect(state.closest(".status")).toHaveAttribute("data-tone", "quiet");
});

test("П6.38: «Хранить копию» stands beside «Только в файле»; the press makes a copy and the line changes", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  const kept: string[] = [];
  server.use(
    http.post("/api/v1/objects/:id/versions/:n/copy", ({ params }) => {
      kept.push(`${params.id}/${params.n}`);
      return HttpResponse.json({ state: "copy" });
    }),
  );
  await renderWithApp(
    <SourcePanel sources={[source({ verdict: "no_text" })]} active={0} onActive={() => {}} />,
  );
  expect(await screen.findByText("Только в файле")).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: "Хранить копию" }));
  expect(await screen.findByText("Копия сохранена")).toBeVisible();
  expect(screen.queryByText("Только в файле")).toBeNull();
  expect(kept).toEqual([`${MANUAL}/1`]);
  expect(screen.queryByRole("button", { name: "Хранить копию" })).toBeNull();
});

test("П6.32: without the file the panel reads the card and shows its DOI as a link; nothing is asked before", async () => {
  const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c9";
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("not_found"))),
    http.get(`/api/v1/records/:ref`, ({ params }) => {
      asked.push(decodeURIComponent(String(params.ref)));
      return HttpResponse.json({
        ref: `atm:${CARD}`,
        target: "atom",
        kind: "document",
        status: "draft",
        review_state: "none",
        recorded_at: "2026-12-26T10:00:00Z",
        agent: "person:ann",
        open_items: [],
        revision: 1,
        payload: {
          kind: "document",
          bib: {
            type: "article-journal",
            author: [{ family: "Иванов" }],
            issued: { "date-parts": [[2020]] },
            DOI: "10.1234/wind.7",
          },
        },
        sources: [],
      });
    }),
  );
  const open = vi.spyOn(window, "open");
  await renderWithApp(
    <SourcePanel
      sources={[
        source({
          verdict: "no_file",
          edition: `atm:${CARD}`,
          selectors: [{ type: "page", value: 3, label: "12" }] as unknown as Source["selectors"],
        }),
      ]}
      active={0}
      onActive={() => {}}
    />,
  );
  expect(await screen.findByText("Иванов, 2020, с. 12")).toBeInTheDocument();
  const link = screen.getByRole("link", { name: "https://doi.org/10.1234/wind.7" });
  expect(link).toHaveAttribute("target", "_blank");
  expect(asked).toEqual([`atm:${CARD}`]);
  expect(open).not.toHaveBeenCalled();
});

test("6.5: a lost file keeps the quote and the answer after «Найти»", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  let state = "not_found";
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView(state))),
    http.head("/api/v1/objects/:id/versions/:n/content", () => new HttpResponse(null, { status: 404 })),
    http.post("/api/v1/documents/find", () => {
      state = "in_place";
      return HttpResponse.json({ bound: 1, found: 1, total: 3 });
    }),
  );
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  expect(await screen.findByText("Файл не найден")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Указать файл" }));
  expect(screen.queryByText("Искали не везде.")).toBeNull();
  expect(await screen.findByRole("button", { name: "Указать" })).toBeInTheDocument();
  expect(screen.getAllByText("В-2 завышает влажность при обмерзании")).toHaveLength(1);
  expect(screen.queryByText("Превью нет")).toBeNull();
  expect(screen.queryByText("Открыть файл")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Найти" }));
  expect(screen.getByLabelText("Путь")).toHaveClass("fld");
  await userEvent.type(screen.getByLabelText("Путь"), "/home/me/far");
  await userEvent.click(screen.getByRole("button", { name: "Найти" }));
  expect(await screen.findByText("Найдено 1 из 3")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Файл не найден")).toBeNull());
  expect(screen.getByText("Найдено 1 из 3")).toBeInTheDocument();
});

test("6.5: a quote of a lost file shows its page in another file of the same work", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  const other = { object: "0193b7c2-5e1a-7d40-9f2e-0000000000a2", version: 3, page: 4, name: "Скан.pdf" };
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("not_found"))),
    http.head("/api/v1/objects/:id/versions/:n/content", () => new HttpResponse(null, { status: 404 })),
    http.get("/api/v1/objects/:id/around", () => HttpResponse.json({ around: null, other })),
  );
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  const there = within(await screen.findByRole("region", { name: "Другой файл той же работы" }));
  expect(there.getByRole("link", { name: "Скан.pdf" })).toHaveAttribute("href", `/object/${other.object}`);
  expect(there.queryByText("стр. файла 4")).toBeNull();
  expect(await there.findByText("Страница PDF")).toBeInTheDocument();
  expect(screen.getByText("В-2 завышает влажность при обмерзании")).toBeVisible();
  await userEvent.click(there.getByRole("button", { name: "Подсветить" }));
  await userEvent.click(there.getByRole("button", { name: "Следующая страница" }));
  expect(screen.queryByText("В-2 завышает влажность при обмерзании")).toBeNull();
  // the file of the source is still lost, and the verdict is still about it
  expect(screen.getByText("Файл не найден")).toBeInTheDocument();
  expect(screen.getAllByText("Страница PDF")).toHaveLength(1);
});

test("6.5: a search that a limit stopped says «Искали не везде.» under «Файл не найден»", async () => {
  const cut = { status: 404, headers: { "X-Amemo-Cut": "1" } };
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView("not_found"))),
    http.head("/api/v1/objects/:id/versions/:n/content", () => new HttpResponse(null, cut)),
  );
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  expect(await screen.findByText("Файл не найден")).toBeInTheDocument();
  expect(screen.getByText("Искали не везде.")).toBeInTheDocument();
});

test("6.5: a moved file the service finds by itself is not called lost", async () => {
  let state = "not_found";
  let looked = 0;
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView(state))),
    http.head("/api/v1/objects/:id/versions/:n/content", () => {
      looked += 1;
      state = "in_place";
      return new HttpResponse(null, { status: 200 });
    }),
  );
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  await waitFor(() => expect(looked).toBe(1));
  expect(screen.queryByText("Файл не найден")).toBeNull();
  expect(screen.queryByRole("button", { name: "Указать файл" })).toBeNull();
});

/** The service that reads the changed file at its place when it is asked for the bytes of version 1. */
function changedFile(status: number, wait?: Promise<void>) {
  let states = ["not_found"];
  const looks: string[] = [];
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json(fileView(...states))),
    http.head("/api/v1/objects/:id/versions/:n/content", async ({ params }) => {
      looks.push(String(params.n));
      await wait;
      states = ["not_found", "in_place"];
      return new HttpResponse(null, { status });
    }),
  );
  return looks;
}

test("6.6: a file changed at its place reads «Файл изменился», its quote stands for the page", async () => {
  let go = () => {};
  const wait = new Promise<void>((done) => {
    go = done;
  });
  const looks = changedFile(404, wait);
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  // while the service looks, neither the page nor a word about the file
  await waitFor(() => expect(looks).toEqual(["1"]));
  expect(screen.queryByText("Страница PDF")).toBeNull();
  expect(screen.queryByText("Файл не найден")).toBeNull();
  go();
  const line = await screen.findByText("Файл изменился");
  expect(line.closest(".status")).toHaveAttribute("data-tone", "wait");
  expect(screen.getAllByText("В-2 завышает влажность при обмерзании")).toHaveLength(1);
  expect(screen.queryByText("Страница PDF")).toBeNull();
  expect(screen.getByRole("button", { name: "Текст страницы" })).toBeInTheDocument();
  // the file is here: nothing to search for, and the replaced bytes are not offered
  expect(screen.queryByRole("button", { name: "Указать файл" })).toBeNull();
  expect(screen.queryByText("Скачать")).toBeNull();
});

test("6.6: the quote of a changed file is back once the text of its page is closed", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  const words = "В-2 завышает влажность при обмерзании";
  changedFile(404);
  server.use(http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages: [words] })));
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  await screen.findByText("Файл изменился");
  const button = screen.getByRole("button", { name: "Текст страницы" });
  await user.click(button);
  await waitFor(() => expect(document.querySelector(".srcpanel__view mark")).toHaveTextContent(words));
  await user.click(button);
  expect(screen.getByText(words)).toBeVisible();
});

test("6.6: a file saved again with the same text shows its page", async () => {
  changedFile(200);
  await renderWithApp(<SourcePanel sources={[source({})]} active={0} onActive={() => {}} />);
  expect(await screen.findByText("Страница PDF")).toBeInTheDocument();
  expect(screen.queryByText("Файл изменился")).toBeNull();
});

test("6.6: a cell of a changed table shows its quote, not «Превью нет»", async () => {
  changedFile(404);
  const cell = source({
    object_name: "Наблюдения.xlsx",
    selectors: [
      { type: "sheet", value: "В-2" },
      { type: "range", value: "B4" },
    ] as unknown as Source["selectors"],
  });
  await renderWithApp(<SourcePanel sources={[cell]} active={0} onActive={() => {}} />);
  expect(await screen.findByText("Файл изменился")).toBeInTheDocument();
  expect(screen.getAllByText("В-2 завышает влажность при обмерзании")).toHaveLength(1);
  expect(screen.queryByText("Превью нет")).toBeNull();
});
