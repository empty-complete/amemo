import { markQuote } from "./DocxView";

test("цитата подсвечивается в отрисованном DOCX, даже с другими пробелами и регистром", () => {
  const root = document.createElement("div");
  root.innerHTML = "<h1>Мачта</h1><p>Растяжки   проверять после каждого шторма и записывать.</p>";
  const mark = markQuote(root, "растяжки проверять после каждого");
  expect(mark?.tagName).toBe("MARK");
  expect(mark?.textContent).toBe("Растяжки   проверять после каждого");
  expect(root.querySelector("p")?.textContent).toBe(
    "Растяжки   проверять после каждого шторма и записывать.",
  );
  expect(markQuote(root, "этого в документе нет")).toBeNull();
});

test("вся цитата через границу слова, начертания и абзаца, без совпадения по одному началу", () => {
  const root = document.createElement("div");
  const lead = "После каждого шторма проверяют растяжки и записывают результат в журнал.";
  root.innerHTML = `<p>${lead} Затем осматривают опору.</p><p>${lead} За<b>тем</b></p><p>меняют трос.</p>`;
  const quote = `${lead} Затем меняют трос.`;
  expect(markQuote(root, quote)).not.toBeNull();
  expect(root.firstElementChild?.querySelector("mark")).toBeNull();
  expect(root.querySelector("b mark")?.textContent).toBe("тем");
  expect(root.lastElementChild?.querySelector("mark")?.textContent).toBe("меняют трос.");
});

test("в строке таблицы подсвечиваются только слова в ячейках", () => {
  const root = document.createElement("div");
  root.innerHTML = "<table><tbody><tr>\n<td>Первое</td>\n<td>Второе</td>\n</tr></tbody></table>";
  expect(markQuote(root, "Первое Второе")).not.toBeNull();
  expect(root.querySelectorAll("td > mark")).toHaveLength(2);
  expect(root.querySelector("tr > mark")).toBeNull();
});
