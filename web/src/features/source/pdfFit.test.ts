import { pdfFit } from "./pdfFit";

const line = (x: number, width: number) => ({ str: "строка", width, transform: [1, 0, 0, 1, x, 40] });

test("масштаб по ширине всех строк с учётом полей листа", () => {
  expect(pdfFit(600, [line(110, 320), line(90, 410)], 10)).toEqual({ read: 410, left: 80 });
  expect(pdfFit(600, [line(240, 20)])).toEqual({ read: 300, left: 100 });
  expect(pdfFit(600, [])).toEqual({ read: 600, left: 0 });
});
