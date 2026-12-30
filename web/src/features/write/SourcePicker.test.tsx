import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import objects from "../../mocks/fixtures/objects-b.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import type { Pos } from "../source/quote";
import type { PickText } from "../source/Selection";
import { SourcePicker } from "./SourcePicker";
import { uploadObject } from "./uploadObject";

vi.mock("./uploadObject", () => ({ uploadObject: vi.fn() }));

vi.mock("../source/PdfPage", () => ({
  default: ({
    page,
    quotePage,
    quoteAnchor,
    url,
    onSelectText,
    onSelectable,
    onPage,
  }: {
    page: number;
    quotePage: number;
    quoteAnchor?: Pos;
    url: string;
    onSelectText?: PickText;
    onSelectable?: (available: boolean) => void;
    onPage?: (n: number) => void;
  }) => (
    <>
      <button
        type="button"
        data-url={url}
        data-quote-page={quotePage}
        data-anchor={quoteAnchor?.span}
        onClick={() => {
          onSelectable?.(true);
          const words = ["Первая цитата.", "Первая цитата.", "Другие слова"];
          onSelectText?.("Первая цитата", page, words, { span: 1, offset: 0 });
        }}
      >
        выделить на странице {page}
      </button>
      <button
        type="button"
        onClick={() => {
          onSelectable?.(false);
          onPage?.(2);
        }}
      >
        Следующая страница
      </button>
      <button
        type="button"
        onClick={() => onSelectText?.("Погрешность ±2 % в диапазоне от 10 до 90 %", 2, [])}
      >
        выделить на странице 2
      </button>
    </>
  ),
}));

test("PDF: найти файл, выделить цитату на странице — источник с цитатой и страницей", async () => {
  const user = userEvent.setup();
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  const search = screen.getByRole("searchbox", { name: "Найти файл по имени, названию или автору" });
  expect(search).toHaveAttribute("placeholder", "Найти файл");
  await user.type(search, "Руковод");
  const file = await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ });
  expect(within(file).getByText("~/Документы/Метео/")).toBeVisible();
  await user.click(file);
  await screen.findByRole("button", { name: "выделить на странице 1" });
  expect(screen.queryByText("страница 1")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Цитата" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Следующая страница" }));
  await user.click(await screen.findByRole("button", { name: "выделить на странице 2" }));
  expect(screen.getByRole("textbox", { name: /Цитата/ })).toHaveValue(
    "Погрешность ±2 % в диапазоне от 10 до 90 %",
  );
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({
      object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a1",
      object_version: 2,
      digest: "sha256:4be7…a91",
      selectors: [{ type: "page", value: "2" }],
      quote: "Погрешность ±2 % в диапазоне от 10 до 90 %",
    }),
  );
});

test.each([
  ["Первая цитата", "1"],
  ["Первая цитата.", "1"],
  ["Первая цитата!", "2"],
  ["Другие слова", "2"],
])("после прокрутки выделение и небольшая правка на той же странице: %s", async (quote, page) => {
  const user = userEvent.setup();
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.click(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ }));
  const select = await screen.findByRole("button", { name: "выделить на странице 1" });
  await user.click(select);
  await user.click(screen.getByRole("button", { name: "Следующая страница" }));
  const field = screen.getByRole("textbox", { name: "Цитата" });
  if (quote !== "Первая цитата") fireEvent.change(field, { target: { value: quote } });
  expect(select).toHaveAttribute("data-quote-page", page);
  if (page === "1") expect(select).toHaveAttribute("data-anchor", "1");
  else expect(select).not.toHaveAttribute("data-anchor");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({ selectors: [{ type: "page", value: page }], quote }),
  );
});

test("введённая вручную цитата следует за счётчиком страниц", async () => {
  const user = userEvent.setup();
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.click(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ }));
  const select = await screen.findByRole("button", { name: "выделить на странице 1" });
  await user.type(screen.getByRole("textbox", { name: "Цитата" }), "Вторая цитата");
  await user.click(screen.getByRole("button", { name: "Следующая страница" }));
  expect(select).toHaveAttribute("data-quote-page", "2");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({ selectors: [{ type: "page", value: "2" }], quote: "Вторая цитата" }),
  );
});

test("PDF: контекст открывается после поля и остаётся у цитаты при переходе на другой лист", async () => {
  const user = userEvent.setup();
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.click(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ }));
  const select = await screen.findByRole("button", { name: "выделить на странице 1" });
  const quote = screen.getByRole("textbox", { name: "Цитата" });
  expect(quote).not.toHaveAttribute("placeholder");
  expect(screen.queryByRole("button", { name: "Контекст" })).toBeNull();
  await user.click(select);
  expect(quote).toHaveValue("Первая цитата");
  expect(quote).toHaveAttribute("placeholder", "Выделите текст на странице");
  await user.click(quote);
  await user.tab();
  const context = screen.getByRole("button", { name: "Контекст" });
  expect(context).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.type(screen.getByRole("textbox", { name: "До цитаты" }), "Начало");
  await user.type(screen.getByRole("textbox", { name: "После цитаты" }), "Конец");
  await user.click(context);
  await user.click(screen.getByRole("button", { name: "Следующая страница" }));
  expect(quote).not.toHaveAttribute("placeholder");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({
      selectors: [{ type: "page", value: "1" }],
      quote: "Первая цитата",
      prefix: "Начало",
      suffix: "Конец",
    }),
  );
});

test("ссылка или DOI сохраняется без изменения", async () => {
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await userEvent.click(screen.getByRole("button", { name: "Ссылка или DOI" }));
  const input = await screen.findByRole("textbox", { name: "Ссылка или DOI" });
  await userEvent.type(input, "10.1234/measure");
  await userEvent.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(expect.objectContaining({ identifier: "10.1234/measure" }));
});

test.each([true, false])("подсказка о выделении есть только с текстом страницы (%s)", async (ready) => {
  const file = {
    ...objects["0193b7c2-5e1a-7d40-9f2e-0000000000a1"],
    original_name: "Фрагмент.md",
    media_type: "text/markdown",
  };
  server.use(
    http.get("/api/v1/objects", () => HttpResponse.json({ items: [file], next_cursor: null })),
    http.get("/api/v1/objects/:id", () => HttpResponse.json(file)),
    http.get("/api/v1/objects/:id/versions/:n/text", () =>
      HttpResponse.json({ pages: ready ? ["Верхняя опора"] : [] }),
    ),
  );
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: /Фрагмент.md/ }));
  await screen.findByText(ready ? "Верхняя опора" : "В файле нет текста");
  if (ready) expect(await screen.findByText(/^Выделите цитату на странице/)).toBeVisible();
  else expect(screen.queryByText(/^Выделите цитату на странице/)).toBeNull();
  expect(screen.getByRole("textbox", { name: /Цитата/ })).toBeVisible();
});

test("таблица: протяжка по ячейкам — лист и диапазон", async () => {
  const user = userEvent.setup();
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.click(await screen.findByRole("button", { name: /Наблюдения_ноябрь.xlsx/ }));
  await user.click(await screen.findByRole("tab", { name: "В-2" }));
  const table = await screen.findByRole("table", { name: "Лист В-2" });
  const cell = (txt: string) => within(table).getAllByRole("cell", { name: txt })[0] as HTMLElement;
  fireEvent.pointerDown(cell("99"));
  fireEvent.pointerEnter(cell("85"));
  fireEvent.pointerUp(cell("85"));
  expect(screen.getByRole("textbox", { name: "Диапазон" })).toHaveValue("B4:C9");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({
      selectors: [
        { type: "sheet", value: "В-2" },
        { type: "range", value: "B4:C9" },
      ],
    }),
  );
});

const uploadInput = () => screen.getByLabelText("Добавить файл", { selector: "input" });
const slowFile = new File(["A"], "A.pdf", { type: "application/pdf" });
const uploaded: Awaited<ReturnType<typeof uploadObject>> = {
  id: "0193b7c2-5e1a-7d40-9f2e-0000000000ff",
  kind: "file",
  original_name: slowFile.name,
  media_type: slowFile.type,
  versions: [{ n: 1, digest: "sha256:abc", size: 1, recorded_at: "2026-03-01T00:00:00Z" }],
  uploaded_version: 1,
};

function delayUpload() {
  let finish!: (fail: boolean) => void;
  const pending = new Promise<typeof uploaded>((resolve, reject) => {
    finish = (fail) => (fail ? reject(new Error("Ошибка A")) : resolve(uploaded));
  });
  vi.mocked(uploadObject).mockReturnValueOnce(pending);
  return async (fail: boolean) => {
    await act(async () => {
      finish(fail);
      await pending.catch(() => {});
    });
  };
}

const linkButton = () => screen.getByRole("button", { name: "Ссылка или DOI" });
const address = () => screen.getByRole("textbox", { name: "Ссылка или DOI" });
const linkQuote = () => screen.getByRole("textbox", { name: /^Цитата —/ });

test.each([true, false])("поздний ответ PDF не вытесняет незавершённую ссылку (ошибка %s)", async (fail) => {
  const user = userEvent.setup();
  const pick = vi.fn();
  const finish = delayUpload();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.upload(uploadInput(), slowFile);
  await user.click(linkButton());
  const identifier = "https://example.org/tower";
  await user.type(address(), identifier);
  await user.type(linkQuote(), "У верхней опоры");
  await finish(fail);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(address()).toHaveValue(identifier);
  expect(linkQuote()).toHaveFocus();
  expect(linkQuote()).toHaveValue("У верхней опоры");
  await user.keyboard(" два датчика");
  expect(pick).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledTimes(1);
  expect(pick).toHaveBeenCalledWith({
    object: "",
    object_name: identifier,
    object_version: 1,
    identifier,
    quote: "У верхней опоры два датчика",
    selectors: [],
  });
});

test.each(["адрес", "цитата"])("в открытой форме после начала загрузки изменяется %s", async (field) => {
  const user = userEvent.setup();
  const finish = delayUpload();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={() => {}} />);
  await user.click(linkButton());
  await user.type(address(), "10.1234/old");
  await user.type(linkQuote(), "У опоры");
  await user.upload(uploadInput(), slowFile);
  // Вставка без нового события фокуса тоже меняет выбор.
  if (field === "адрес") fireEvent.change(address(), { target: { value: "10.1234/new" } });
  else fireEvent.change(linkQuote(), { target: { value: "У башни" } });
  await finish(field === "цитата");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(address()).toHaveValue(field === "адрес" ? "10.1234/new" : "10.1234/old");
  expect(linkQuote()).toHaveValue(field === "цитата" ? "У башни" : "У опоры");
});

test("при повторном переходе к PDF одинаковые слова не связывают два источника", async () => {
  const user = userEvent.setup();
  const pick = vi.fn();
  const finish = delayUpload();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.upload(uploadInput(), slowFile);
  await user.click(linkButton());
  await finish(false);
  await user.type(address(), "10.1234/tower");
  await user.type(linkQuote(), "Первая цитата");
  await user.click(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ }));
  const select = await screen.findByRole("button", { name: "выделить на странице 1" });
  expect(screen.getByRole("textbox", { name: "Цитата" })).toHaveValue("");
  await user.click(select);
  await user.click(screen.getByRole("button", { name: "Контекст" }));
  await user.type(screen.getByRole("textbox", { name: "До цитаты" }), "Из руководства");
  await user.click(screen.getByRole("button", { name: "Другой файл" }));
  await user.click(linkButton());
  expect(address()).toHaveValue("10.1234/tower");
  expect(linkQuote()).toHaveValue("Первая цитата");
  vi.mocked(uploadObject).mockResolvedValueOnce(uploaded);
  await user.upload(uploadInput(), slowFile);
  const preview = await screen.findByRole("button", { name: "выделить на странице 1" });
  const quote = screen.getByRole("textbox", { name: "Цитата" });
  expect(quote).toHaveValue("");
  expect(preview).not.toHaveAttribute("data-anchor");
  await user.click(screen.getByRole("button", { name: "Следующая страница" }));
  await user.type(quote, "Первая цитата");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith({
    object: `obj:${uploaded.id}`,
    object_name: slowFile.name,
    media_type: slowFile.type,
    object_version: 1,
    digest: "sha256:abc",
    selectors: [{ type: "page", value: "2" }],
    quote: "Первая цитата",
    prefix: "",
    suffix: "",
  });
});

test.each([true, false])("поздний ответ A не меняет цитату из B (ошибка %s)", async (fail) => {
  const user = userEvent.setup();
  const pick = vi.fn();
  const finish = delayUpload();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.upload(uploadInput(), slowFile);
  await user.click(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ }));
  await user.click(await screen.findByRole("button", { name: "Следующая страница" }));
  await user.click(screen.getByRole("button", { name: "выделить на странице 2" }));
  await user.click(screen.getByRole("button", { name: "Контекст" }));
  await user.type(screen.getByRole("textbox", { name: "До цитаты" }), "Начало");
  await finish(fail);
  expect(screen.queryByText("Ошибка A")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({
      object: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000a1",
      object_version: 2,
      selectors: [{ type: "page", value: "2" }],
      quote: "Погрешность ±2 % в диапазоне от 10 до 90 %",
      prefix: "Начало",
    }),
  );
});

function ReopenPicker() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Открыть
      </button>
      <SourcePicker open={open} onClose={() => setOpen(false)} onPick={() => {}} />
    </>
  );
}

test("отмена убирает черновик ссылки и не возвращает предыдущую загрузку", async () => {
  const user = userEvent.setup();
  const finish = delayUpload();
  await renderWithApp(<ReopenPicker />);
  await user.upload(uploadInput(), slowFile);
  await user.click(linkButton());
  await user.type(address(), "10.1234/tower");
  await user.type(linkQuote(), "Показания с мачты");
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  await user.click(await screen.findByRole("button", { name: "Открыть" }));
  await finish(false);
  await user.click(linkButton());
  expect(address()).toHaveValue("");
  expect(linkQuote()).toHaveValue("");
  expect(screen.getByRole("button", { name: "Добавить" })).toBeDisabled();
});

test.each([true, false])("отмена загрузки, повторное открытие и повтор после ошибки (%s)", async (fail) => {
  const user = userEvent.setup();
  const finish = delayUpload();
  await renderWithApp(<ReopenPicker />);
  await user.upload(uploadInput(), slowFile);
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  await user.click(await screen.findByRole("button", { name: "Открыть" }));
  await finish(fail);
  expect(screen.queryByText("Ошибка A")).toBeNull();
  expect(screen.getByRole("searchbox")).toBeVisible();
  vi.mocked(uploadObject).mockRejectedValueOnce(new Error("Повторите")).mockResolvedValueOnce(uploaded);
  await user.upload(uploadInput(), slowFile);
  expect(await screen.findByText("Повторите")).toBeVisible();
  await user.upload(uploadInput(), slowFile);
  expect(await screen.findByRole("button", { name: "выделить на странице 1" })).toBeVisible();
  expect(screen.queryByText("Повторите")).toBeNull();
});

test("ответ предыдущей загрузки не вытесняет новую", async () => {
  const user = userEvent.setup();
  const finish = delayUpload();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={() => {}} />);
  await user.upload(uploadInput(), slowFile);
  vi.mocked(uploadObject).mockResolvedValueOnce({ ...uploaded, original_name: "B.pdf" });
  await user.upload(uploadInput(), new File(["B"], "B.pdf", { type: slowFile.type }));
  await screen.findByText("B.pdf");
  await finish(false);
  expect(screen.getByText("B.pdf")).toBeVisible();
});

test("повторная загрузка прежней версии показывает и прикрепляет загруженный файл", async () => {
  const user = userEvent.setup();
  const id = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
  const older = { n: 1, digest: `sha256:${"a".repeat(64)}`, size: 12, recorded_at: "2026-03-01T00:00:00Z" };
  vi.mocked(uploadObject).mockResolvedValueOnce({
    id,
    kind: "file",
    original_name: "Руководство.pdf",
    media_type: "application/pdf",
    versions: [older, { ...older, n: 2, digest: `sha256:${"b".repeat(64)}` }],
    uploaded_version: 1,
  });
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  const file = new File(["old pdf"], "Руководство.pdf", { type: "application/pdf" });
  await user.upload(screen.getByLabelText("Добавить файл", { selector: "input" }), file);
  expect(uploadObject).toHaveBeenCalledWith(file);
  const preview = await screen.findByRole("button", { name: "выделить на странице 1" });
  expect(preview).toHaveAttribute("data-url", `${location.origin}/api/v1/objects/${id}/versions/1/content`);
  await user.click(preview);
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(expect.objectContaining({ object_version: 1, digest: older.digest }));
});

test("a file changed at its place is shown and quoted in its present version", async () => {
  const user = userEvent.setup();
  const file = objects["0193b7c2-5e1a-7d40-9f2e-0000000000a1"];
  const [first, second] = file.versions;
  let looked = false;
  server.use(
    // the list says nothing about where a file lies
    http.get("/api/v1/objects", () =>
      HttpResponse.json({ items: [{ ...file, versions: [first] }], next_cursor: null }),
    ),
    http.get("/api/v1/objects/:id", () => {
      const old = { ...first, state: "not_found" };
      const now = { ...second, state: "in_place" };
      return HttpResponse.json({ ...file, versions: looked ? [old, now] : [old] });
    }),
    http.head("/api/v1/objects/:id/versions/:n/content", () => {
      looked = true;
      return new HttpResponse(null, { status: 404 });
    }),
  );
  const pick = vi.fn();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={pick} />);
  await user.click(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ }));
  const page = () => screen.getByRole("button", { name: "выделить на странице 1" });
  await waitFor(() => expect(page().getAttribute("data-url")).toContain("/versions/2/"));
  await user.click(page());
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(pick).toHaveBeenCalledWith(expect.objectContaining({ object_version: 2, digest: second?.digest }));
});

test("род файла: «PDF» оставляет в списке только PDF", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={() => {}} />);
  expect(await screen.findByRole("button", { name: /Наблюдения_ноябрь.xlsx/ })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "PDF" }));
  expect(await screen.findByRole("button", { name: /Руководство_МС-1.pdf/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Наблюдения_ноябрь.xlsx/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "PDF" })).toHaveAttribute("aria-pressed", "true");
});

test("поиск файла спрашивает службу словами о карточке: название, автор, год", async () => {
  const user = userEvent.setup();
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/objects", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("q") ?? "");
      return HttpResponse.json({ items: [], next_cursor: null });
    }),
  );
  await renderWithApp(<SourcePicker open onClose={() => {}} onPick={() => {}} />);
  await user.type(
    screen.getByRole("searchbox", { name: "Найти файл по имени, названию или автору" }),
    "Петров 2019",
  );
  await vi.waitFor(() => expect(asked.at(-1)).toBe("Петров 2019"));
});
