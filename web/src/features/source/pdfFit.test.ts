import { addPage, pdfFit } from "./pdfFit";

const line = (x: number, width: number) => ({ str: "строка", width, transform: [1, 0, 0, 1, x, 40] });

test("масштаб по ширине всех строк с учётом полей листа", () => {
  expect(pdfFit(600, [line(110, 320), line(90, 410)], 10)).toEqual({ read: 450, left: 60 });
  expect(pdfFit(600, [line(240, 20)])).toEqual({ read: 450, left: 25 });
  expect(pdfFit(600, [])).toEqual({ read: 600, left: 0 });
});

test("короткий заголовок не обрезает следующую страницу, а возврат не меняет масштаб", () => {
  const size = { w: 600, h: 800 };
  const title = { ...size, ...pdfFit(600, [line(200, 200)]) };
  const body = { ...size, ...pdfFit(600, [line(40, 510)]) };
  const first = addPage({ widest: 0, sizes: new Map() }, 1, title);
  expect(first.widest).toBe(450);
  const next = addPage(first, 2, body);
  expect(next.widest).toBe(510);
  expect(next.sizes.get(2)?.left).toBe(40);
  expect(addPage(next, 1, title)).toBe(next);
  expect(addPage(next, 3, title).widest).toBe(510);
});
