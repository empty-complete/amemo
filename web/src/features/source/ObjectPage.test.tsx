import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import objects from "../../mocks/fixtures/objects-b.json";
import views from "../../mocks/fixtures/records-b.json";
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
const openFile = async (id: typeof SHEET | typeof MANUAL) => {
  await userEvent.click(await screen.findByRole("button", { name: objects[id].original_name }));
};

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

test("цитата Markdown с разметкой в конце отмечена целиком, как на странице", async () => {
  const lead = "После каждого шторма проверяют растяжки и записывают результат в журнал.";
  const quote = `${lead}\n\n- **Опора** и \`трос\`\n- [Замеры](https://example.org)`;
  const pages = [`${lead} Другой абзац.\n\n${quote}`];
  server.use(http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages })));
  const anchor = quote.replace(/\s+/g, " ");
  await renderWithApp(<MarkdownView id={MANUAL} version={1} quotes={[anchor]} whenMarked="Взять" />);
  expect(await screen.findByText("Взять")).toBeVisible();
  expect(document.querySelector(".mdfile p:first-child mark")).toBeNull();
  expect(document.querySelector(".mdfile p mark")).toHaveTextContent(lead);
  expect(document.querySelector(".mdfile strong mark")).toHaveTextContent("Опора");
  expect(document.querySelector(".mdfile code mark")).toHaveTextContent("трос");
  expect(document.querySelector(".mdfile a mark")).toHaveTextContent("Замеры");
});

test("в блоке кода Markdown цитата сохраняет подчёркивания", async () => {
  const quote = "def __init__(self)";
  const pages = [`~~~\n${quote}:\n~~~`];
  server.use(http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages })));
  await renderWithApp(<MarkdownView id={MANUAL} version={1} quotes={[quote]} whenMarked="Взять" />);
  expect(await screen.findByText("Взять")).toBeVisible();
  expect(document.querySelector(".mdfile pre mark")).toHaveTextContent(quote);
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

test("источник-таблица: лист с цитируемым диапазоном, ссылки и неразобранные листы по нажатию", async () => {
  await renderWithApp(<ObjectPage objectId={SHEET} />, `/object/${SHEET}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Наблюдения ноябрь" })).toBeInTheDocument();
  expect(screen.queryByText("~/Документы/Метео/Наблюдения_ноябрь.xlsx")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  const records = screen.getByRole("button", { name: "Записи отсюда 1" });
  expect(records).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(records);
  expect(await screen.findByText(/лист В-2, B4:C9/)).toBeInTheDocument();
  expect(await screen.findByText("Урок")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Не разобрано 2" }));
  expect(screen.getByText("Т-1, Д-3")).toBeInTheDocument();
  await openFile(SHEET);
  const table = await screen.findByRole("table", { name: "Лист В-2" });
  const cited = within(table)
    .getAllByRole("cell")
    .filter((c) => c.hasAttribute("data-cited"));
  expect(cited).toHaveLength(12);
  expect(cited[0]).toHaveTextContent("99");
  expect(table.closest(".sheet")?.querySelector("p")).toBeNull();
});

test("старый диапазон не отмечается, когда предложенных слов на листе нет", async () => {
  await renderWithApp(
    <SheetPreview
      id={SHEET}
      version={2}
      sheets={["В-2"]}
      cited={[{ sheet: "В-2", range: "B4:C4" }]}
      anchor="Другой замер"
      whenMarked="Взять"
    />,
  );
  const table = await screen.findByRole("table", { name: "Лист В-2" });
  expect(table.querySelector("td[data-cited]")).toBeNull();
  expect(screen.queryByText("Взять")).toBeNull();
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
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Скопировать путь" }));
  expect(write).toHaveBeenCalledWith("~/Документы/Метео/Наблюдения_ноябрь.xlsx");
  await waitFor(() => expect(screen.getByText("Путь скопирован")).toBeInTheDocument());
});

test("the attached file shows its own name and Copy path keeps the original location", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const name = "Копия руководства.pdf";
  const copy = { ...objects[MANUAL], original_name: name };
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(copy)));
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  const file = await screen.findByRole("button", { name });
  expect(within(file).getByText(name)).toBeVisible();
  expect(file).not.toHaveAttribute("data-tip", copy.logical_paths[0]);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Скопировать путь" }));
  expect(write).toHaveBeenCalledWith(copy.logical_paths[0]);
});

test("agent access is a menu tick and sends only the permission", async () => {
  const sent: unknown[] = [];
  const versions = objects[MANUAL].versions.map((v) => ({ ...v, digest: null }));
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json({ ...objects[MANUAL], versions, agents: true })),
    http.put("/api/v1/objects/:id/agents", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ allowed: false });
    }),
  );
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  expect(await screen.findByRole("button", { name: objects[MANUAL].original_name })).toBeVisible();
  expect(screen.queryByText("Для агентов")).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Ещё" }));
  const agents = await screen.findByRole("menuitem", { name: "Для агентов" });
  expect(agents.querySelector("svg")).not.toBeNull();
  await userEvent.click(agents);
  await waitFor(() => expect(sent).toEqual([{ allowed: false }]));
});

test("PDF: страница с цитатами и бриф из заметки о файле", async () => {
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  await openFile(MANUAL);
  expect(await screen.findByText("PDF, страница 2, цитат 3")).toBeInTheDocument();
  // the label comes first, the body of the note with a second request
  const brief = await screen.findByRole("region", { name: "О файле" });
  await waitFor(() => expect(brief).toHaveTextContent("раздел 4.2"));
});

test("в названии письма остаются дробь, подчёркивание и точка", async () => {
  const title = "Письмо № 12/05 о смете_А.2";
  const message = { ...objects[MANUAL], kind: "message", original_name: title, versions: [], cited_by: [] };
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json(message)));
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  expect(await screen.findByRole("heading", { level: 1, name: title })).toBeVisible();
});

test("нет объекта — ошибка словами", async () => {
  await renderWithApp(<ObjectPage objectId="нет" />, "/object/нет");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не найдено.");
});

test("the file uses its own document rows and tags, without a path, id or fingerprint", async () => {
  const id = "atm:0193b7c2-5e1a-7d40-9f2e-000000000011";
  const record = views["atm:0193b7c2-5e1a-7d40-9f2e-00000000000b"];
  const label = "Ветер";
  const cards = [{ id, label, part: null, short: label }];
  const payload = {
    kind: "document",
    label: { ru: label },
    bib: { type: "article-journal", DOI: "10.1234/wind" },
    tags: ["метео"],
  };
  server.use(
    http.get("/api/v1/objects/:id", () => HttpResponse.json({ ...objects[MANUAL], cards })),
    http.get("/api/v1/records/:ref", ({ params }) => {
      if (params.ref === id) return HttpResponse.json({ ...record, ref: id, payload, sources: [] });
    }),
  );
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  const article = await screen.findByRole("article", { name: label });
  expect(await within(article).findByRole("link", { name: "10.1234/wind" })).toBeVisible();
  expect(within(article).getByRole("link", { name: "#метео" })).toBeVisible();
  expect(within(article).getByText(/^2 страницы, /)).toBeVisible();
  expect(within(article).getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(article).not.toHaveTextContent(MANUAL);
  expect(article).not.toHaveTextContent(/sha256|~\/Документы|Управление документом/);
  expect(article.querySelector(".widget, .props, .ft")).toBeNull();
});

test("an own file in the view cache still opens and has a reader", async () => {
  const manual = objects[MANUAL];
  const versions = manual.versions.map((v) => ({ ...v, state: "in_cloud" }));
  server.use(http.get("/api/v1/objects/:id", () => HttpResponse.json({ ...manual, versions })));
  await renderWithApp(<ObjectPage objectId={MANUAL} />, `/object/${MANUAL}`);
  expect(await screen.findByRole("link", { name: "Открыть" })).toBeVisible();
  await openFile(MANUAL);
  expect(await screen.findByText(/PDF, страница/)).toBeVisible();
});

test("a version whose file is not here gets no preview of its bytes", async () => {
  const sheet = db.objects[SHEET] as unknown as { versions: { state?: string }[] };
  const kept = sheet.versions.map((v) => v.state);
  for (const v of sheet.versions) v.state = "not_found";
  try {
    await renderWithApp(<ObjectPage objectId={SHEET} />, `/object/${SHEET}`);
    expect(await screen.findByRole("button", { name: "Указать файл" })).toBeInTheDocument();
    expect(screen.getAllByText("Файл не найден")).toHaveLength(1);
    await openFile(SHEET);
    expect(screen.queryByRole("table")).toBeNull();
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
    server.use(http.get("/api/v1/objects/:id/versions/:n/text", () => HttpResponse.json({ pages: [] })));
    expect(await screen.findByText("Не скачан")).toBeInTheDocument();
    await openFile(MANUAL);
    expect(await screen.findByText("Не удалось прочитать")).toBeInTheDocument();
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
    await openFile(MANUAL);
    const pdf = await screen.findByText(/PDF, страница/);
    expect(pdf.getAttribute("data-url")).toContain("/versions/1/");
    expect(screen.queryByText("Файл не найден")).toBeNull();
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
  await openFile(MANUAL);
  const pdf = await screen.findByText(/PDF, страница/);
  expect(pdf.getAttribute("data-url")).toContain("/versions/2/");
  expect(screen.queryByText("Файл не найден")).toBeNull();
  expect(screen.queryByRole("button", { name: "Указать файл" })).toBeNull();
});
