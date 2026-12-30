import { addPage, drawRatio, pageInView, pageScale, pdfFit, pickerLeft, quoteLeft } from "./pdfFit";

const line = (x: number, width: number) => ({ str: "строка", width, transform: [12, 0, 0, 12, x, 40] });

test("масштаб по ширине всех строк с учётом полей листа", () => {
  const text = { read: 450, measured: true, min: 11 / 12 };
  expect(pdfFit(600, [line(110, 320), line(90, 410)], 10)).toEqual({ ...text, left: 60, start: 80 });
  expect(pdfFit(600, [line(240, 20)])).toEqual({ ...text, left: 25, start: 240 });
  expect(pdfFit(600, [])).toEqual({ read: 600, left: 0, measured: false, min: 0 });
});

test("выбор после скана: начало узкой колонки, буквы и запас холста при обоих масштабах", () => {
  const paper = 1200;
  const scan = { w: paper, h: 800, ...pdfFit(paper, []) };
  const right = { ...scan, ...pdfFit(paper, [line(920, 180)]) };
  const first = addPage({ widest: 0, sizes: new Map() }, 1, scan, paper);
  const layout = addPage(first, 2, right, paper);
  const room = 312;
  const fit = pageScale(layout, 1, paper, room);
  expect(fit).toBe(room / paper);
  expect(pickerLeft(scan, fit, room + 16)).toBe(-8);
  expect(drawRatio(fit, scan.min, 1)).toBe(1);
  for (const zoom of [1, 1.5]) {
    const scale = pageScale(layout, 2, paper, room) * zoom;
    expect(scale * 12).toBeCloseTo(11 * zoom);
    const width = room + 16;
    const offset = Math.min(pickerLeft(right, scale, width), paper * scale - width);
    const start = 920 * scale - offset;
    expect(start).toBeGreaterThanOrEqual(7.99);
    expect(start + 180 * scale).toBeLessThanOrEqual(width);
    const draw = (room * zoom) / (0.75 * paper);
    expect(drawRatio(draw, right.min, zoom)).toBe(2);
    expect(drawRatio(draw, right.min, 0)).toBe(1);
    expect(drawRatio(0.8 * zoom, right.min, zoom) * 0.8 * zoom).toBeCloseTo(scale);
  }
});

test("панель даёт основному тексту 11 пикселей, не считая заголовок и сноски за весь текст", () => {
  const items = [
    { ...line(10, 30), height: 12 },
    { ...line(10, 260), height: 5, str: "Строка основного текста" },
    { ...line(10, 10), height: 2 },
  ];
  const page = { w: 600, h: 800, ...pdfFit(600, items, 0, 2) };
  const layout = addPage({ widest: 0, sizes: new Map() }, 1, page, page.w);
  expect(pageScale(layout, 1, page.w, 300)).toBe(11 / 10);
  expect(pageScale(layout, 1, page.w, 800)).toBe(800 / 520);
  expect(pageScale(layout, 1, page.w, 300, false)).toBe(300 / 520);
});

test("мелкий текст соседней страницы не увеличивает масштаб страницы цитаты", () => {
  const page = (height: number) => ({ w: 600, h: 800, ...pdfFit(600, [{ ...line(60, 480), height }]) });
  const empty = { widest: 0, sizes: new Map() };
  const first = addPage(empty, 4, page(10), 600);
  const next = addPage(first, 5, page(5), 600);
  expect(pageScale(first, 4, 600, 350, true, 4)).toBe(1.1);
  expect(pageScale(next, 4, 600, 350, true, 4)).toBe(1.1);
  expect(pageScale(next, 5, 600, 350, true, 4)).toBe(1.1);
  const earlier = addPage(empty, 5, page(5), 600);
  expect(pageScale(earlier, 4, 600, 350, true, 4)).toBe(350 / 480);
  expect(pageScale(addPage(earlier, 4, page(10), 600), 4, 600, 350, true, 4)).toBe(1.1);
});

test("после смены масштаба цитата справа остаётся у края окна", () => {
  const sheet = document.createElement("div");
  Object.defineProperty(sheet, "offsetLeft", { value: 8 });
  Object.defineProperty(sheet, "offsetWidth", { configurable: true, value: 600 });
  expect(quoteLeft(sheet, 0.75)).toBe(434);
  Object.defineProperty(sheet, "offsetWidth", { value: 800 });
  expect(quoteLeft(sheet, 0.75)).toBe(584);
});

test("короткий заголовок не обрезает следующую страницу, а возврат не меняет масштаб", () => {
  const size = { w: 600, h: 800 };
  const title = { ...size, ...pdfFit(600, [line(200, 200)]) };
  const body = { ...size, ...pdfFit(600, [line(40, 510)]) };
  const first = addPage({ widest: 0, sizes: new Map() }, 1, title, size.w);
  expect(first.widest).toBe(450);
  const next = addPage(first, 2, body, size.w);
  expect(next.widest).toBe(510);
  expect(next.sizes.get(2)?.left).toBe(40);
  expect(addPage(next, 1, title, size.w)).toBe(next);
  expect(addPage(next, 3, title, size.w).widest).toBe(510);
  expect(pageScale(next, 1, size.w, 464)).toBe(pageScale(next, 2, size.w, 464));
});

test("широкая таблица и скан не уменьшают текст соседней страницы", () => {
  const page = { w: 600, h: 800, ...pdfFit(600, [line(60, 480)]) };
  const table = { w: 1190, h: 840, ...pdfFit(1190, [line(70, 1050)]) };
  const scan = { w: 600, h: 800, ...pdfFit(600, []) };
  const first = addPage({ widest: 0, sizes: new Map() }, 1, page, page.w);
  const layout = addPage(addPage(first, 2, table, page.w), 3, scan, page.w);
  expect(pageScale(layout, 1, page.w, 464)).toBe(pageScale(first, 1, page.w, 464));
  expect(pageScale(layout, 1, page.w, 464)).toBe(464 / 480);
  expect(pageScale(layout, 2, page.w, 464)).toBe(11 / 12);
  expect(pageScale(layout, 3, page.w, 464)).toBe(464 / 600);
});

test("кнопка под страницей не двигает линию счётчика", () => {
  const frame = document.createElement("div");
  const doc = frame.appendChild(document.createElement("section"));
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 400, 640);
  doc.getBoundingClientRect = () => new DOMRect(0, 40, 400, doc.clientHeight);
  Object.defineProperty(doc, "scrollHeight", { value: 1600 });
  for (const n of [1, 2]) {
    const sheet = doc.appendChild(document.createElement("div"));
    sheet.dataset.page = String(n);
    Object.defineProperty(sheet, "offsetTop", { value: (n - 1) * 800 });
  }
  doc.scrollTop = 520;
  Object.defineProperty(doc, "clientHeight", { configurable: true, value: 600 });
  expect(pageInView(doc)).toBe(2);
  Object.defineProperty(doc, "clientHeight", { value: 490 });
  expect(pageInView(doc)).toBe(2);
  doc.scrollTop = 480;
  expect(pageInView(doc)).toBe(1);
});
