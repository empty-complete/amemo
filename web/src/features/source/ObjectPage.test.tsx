import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import objects from "../../mocks/fixtures/objects-b.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { MarkdownView, SelectQuote } from "./FileViews";
import { ObjectPage, unparsed } from "./ObjectPage";
import { parseRange, SheetPreview } from "./SheetPreview";

vi.mock("./PdfPage", () => ({
  default: ({ url, page, quotes }: { url: string; page: number; quotes: string[] }) => (
    <div data-url={url}>
      PDF, страница {page}, цитат {quotes.length}
    </div>
  ),
}));

const MANUAL = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
const SHEET = "0193b7c2-5e1a-7d40-9f2e-0000000000a2";

test("диапазон A1 в номера", () => {
  expect(parseRange("B4:C9")).toEqual({ c1: 2, c2: 3, r1: 4, r2: 9 });
  expect(parseRange("AA10")).toEqual({ c1: 27, c2: 27, r1: 10, r2: 10 });
  expect(parseRange("нет")).toBeNull();
});

test("цитата файла Markdown видна и в свёрнутой выноске", async () => {
  const pages = ["> [!note]- Замер\n> Динамометр ставят выше талрепа."];
  server.use(http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages })));
  await renderWithApp(<MarkdownView id={MANUAL} version={1} quotes={["Динамометр ставят"]} />);
  const quote = await screen.findByText("Динамометр ставят");
  expect(quote.closest("details")).toHaveProperty("open", true);
});

test("в цитате из файла Markdown нет слова, которое нарисовала выноска", async () => {
  const pages = ["> [!tip]\n> Динамометр ставят выше талрепа."];
  server.use(http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages })));
  const onQuote = vi.fn();
  await renderWithApp(
    <SelectQuote onQuote={onQuote}>
      <MarkdownView id={MANUAL} version={1} quotes={[]} />
    </SelectQuote>,
  );
  const word = await screen.findByText("Совет");
  const range = document.createRange();
  range.selectNodeContents(word.closest(".callout") as Element);
  const selection = window.getSelection() as Selection;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.mouseUp(word);
  selection.selectAllChildren(word);
  fireEvent.mouseUp(word);
  selection.removeAllRanges();
  expect(onQuote.mock.calls).toEqual([["Динамометр ставят выше талрепа."]]);
});

test("не разобрано: листы без цитат при частичном разборе", () => {
  expect(unparsed(objects[SHEET] as never, String)).toEqual(["Т-1", "Д-3"]);
  expect(unparsed(objects[MANUAL] as never, (n) => `с. ${n}`)).toEqual(["с. 1"]);
});

test("источник-таблица: свойства, превью листа с цитируемым диапазоном, ссылки сюда", async () => {
  await renderWithApp(<ObjectPage objectId={SHEET} />, `/object/${SHEET}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Наблюдения ноябрь" })).toBeInTheDocument();
  expect(screen.getByText("~/Документы/Метео/Наблюдения_ноябрь.xlsx")).toBeInTheDocument();
  const table = await screen.findByRole("table", { name: "Лист В-2" });
  const cited = within(table)
    .getAllByRole("cell")
    .filter((c) => c.hasAttribute("data-cited"));
  expect(cited).toHaveLength(12);
  expect(cited[0]).toHaveTextContent("99");
  expect(table.closest(".sheet")?.querySelector("p")).toBeNull();
  const citing = screen.getByRole("region", { name: "Ссылаются на этот файл" });
  expect(citing).toHaveTextContent("лист В-2, B4:C9");
  // the kind in words, not its code
  expect(await within(citing).findByText("Урок")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Не разобрано" })).toHaveTextContent("Т-1");
});

test("один лист без вкладки", async () => {
  await renderWithApp(<SheetPreview id={SHEET} version={2} sheets={["В-2"]} cited={[]} />);
  expect(await screen.findByRole("table", { name: "Лист В-2" })).toBeInTheDocument();
  expect(screen.queryByRole("tablist")).toBeNull();
});

test("«Скопировать путь» пишет в буфер и говорит об этом", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await renderWithApp(<ObjectPage objectId={SHEET} />, `/object/${SHEET}`);
  await user.click(await screen.findByRole("button", { name: "Скопировать путь" }));
  expect(write).toHaveBeenCalledWith("~/Документы/Метео/Наблюдения_ноябрь.xlsx");
  await waitFor(() => expect(screen.getByText("Путь скопирован")).toBeInTheDocument());
});

test("PDF: страница с цитатами и бриф из заметки о файле", async () => {
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  expect(await screen.findByText("PDF, страница 2, цитат 3")).toBeInTheDocument();
  // the label comes first, the body of the note with a second request
  const brief = await screen.findByRole("region", { name: "О файле" });
  await waitFor(() => expect(brief).toHaveTextContent("раздел 4.2"));
});

test("нет объекта — ошибка словами", async () => {
  await renderWithApp(<ObjectPage objectId="нет" />, "/object/нет");
  expect(await screen.findByRole("alert")).toHaveTextContent("Объекта нет нет");
});

test("each version says where its file is: in place, copy, not found", async () => {
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  const versions = await screen.findByRole("region", { name: "Версии" });
  expect(within(versions).getByText("На месте")).toHaveAttribute("data-state", "in_place");
  expect(within(versions).getByText("Копия")).toHaveAttribute("data-state", "copy");
  await renderWithApp(<ObjectPage objectId={SHEET} />, `/object/${SHEET}`);
  const missing = (await screen.findAllByText("Не найден")).at(-1);
  expect(missing).toHaveAttribute("data-state", "not_found");
  expect(missing).toHaveClass("file-state-not_found");
});

test("a version whose file is not here gets no preview of its bytes", async () => {
  const sheet = db.objects[SHEET] as unknown as { versions: { state?: string }[] };
  const kept = sheet.versions.map((v) => v.state);
  for (const v of sheet.versions) v.state = "not_found";
  try {
    await renderWithApp(<ObjectPage objectId={SHEET} />, `/object/${SHEET}`);
    const preview = await screen.findByRole("region", { name: "Превью" });
    expect(within(preview).queryByRole("table")).toBeNull();
    expect(await within(preview).findByText("Файла здесь нет")).toBeInTheDocument();
  } finally {
    sheet.versions.forEach((v, i) => {
      v.state = kept[i];
    });
  }
});

test("a file that a cloud drive keeps only online is not read by the preview: it waits for «Открыть»", async () => {
  const manual = db.objects[MANUAL] as unknown as { versions: { state?: string }[] };
  const kept = manual.versions.map((v) => v.state);
  for (const v of manual.versions) v.state = "not_downloaded";
  try {
    await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
    const preview = await screen.findByRole("region", { name: "Превью" });
    expect(within(preview).getByText("Не скачан")).toBeInTheDocument();
    expect(screen.queryByText(/PDF, страница/)).toBeNull();
    expect(screen.getByRole("link", { name: "Открыть" })).toBeInTheDocument();
  } finally {
    manual.versions.forEach((v, i) => {
      v.state = kept[i];
    });
  }
});

test("a file put back to earlier bytes is read on its page: the version at its path (documents-lookup-3)", async () => {
  const manual = db.objects[MANUAL] as unknown as {
    back?: number;
    versions: [{ state?: string }, { state?: string }];
  };
  const kept = manual.versions.map((v) => v.state);
  manual.back = 1;
  manual.versions[0].state = "in_place";
  manual.versions[1].state = "not_found";
  try {
    await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
    const pdf = await screen.findByText(/PDF, страница/);
    expect(pdf.getAttribute("data-url")).toContain("/versions/1/");
    expect(screen.queryByText("Файла здесь нет")).toBeNull();
  } finally {
    delete manual.back;
    manual.versions.forEach((v, i) => {
      v.state = kept[i];
    });
  }
});

test("a file changed at its place is not «Не найден» on its page: the look brings version 2", async () => {
  const view = objects[MANUAL] as unknown as { versions: { state?: string }[] };
  const [first, second] = view.versions;
  let looked = false;
  server.use(
    http.get("/api/v1/objects/:id", () => {
      const old = { ...first, state: "not_found" };
      const versions = looked ? [old, { ...second, state: "in_place" }] : [old];
      return HttpResponse.json({ ...view, versions });
    }),
    http.head("/api/v1/objects/:id/versions/:n/content", () => {
      looked = true;
      return new HttpResponse(null, { status: 404 });
    }),
  );
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  const pdf = await screen.findByText(/PDF, страница/);
  expect(pdf.getAttribute("data-url")).toContain("/versions/2/");
  expect(screen.queryByText("Файла здесь нет")).toBeNull();
  // once said, «Указать» would stay: it was never said
  expect(screen.queryByRole("button", { name: "Указать" })).toBeNull();
});
