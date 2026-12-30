import { findQuote, normalize } from "./quote";

test("нормализация: пробелы, неразрывные пробелы, переносы, кавычки, минусы", () => {
  expect(normalize("от −40 до +60 °C")).toBe(normalize("от -40 до +60 °C"));
  expect(normalize("погреш-\nность")).toBe("погрешность");
  expect(normalize("«Т-1»")).toBe('"т-1"');
});

test("цитата через несколько спанов — начало и конец по спанам", () => {
  const spans = [
    "Датчик влажности В-2 измеряет относительную влажность от 0 до 100 %.",
    "Погрешность ±2 % в диапазоне",
    " от 10 до 90 %, вне его погрешность не нормируется.",
  ];
  expect(findQuote(spans, "Погрешность ±2 % в диапазоне от 10 до 90 %")).toEqual({
    start: { span: 1, offset: 0 },
    end: { span: 2, offset: 14 },
  });
});

test("перенос слова между спанами", () => {
  expect(findQuote(["вне его погреш-", "ность не нормируется"], "погрешность не")).toEqual({
    start: { span: 0, offset: 8 },
    end: { span: 1, offset: 8 },
  });
});

test("«й» и «ё» двумя знаками, как в PDF, — те же буквы, и последняя отмечена целиком", () => {
  const spans = ["Нижний ёлочный край-", "ний ряд"].map((s) => s.normalize("NFD"));
  expect(findQuote(spans, "Нижний")).toEqual({ start: { span: 0, offset: 0 }, end: { span: 0, offset: 7 } });
  expect(findQuote(spans, "ёлочный крайний")).toEqual({
    start: { span: 0, offset: 8 },
    end: { span: 1, offset: 4 },
  });
});

test("цитаты нет — null", () => {
  expect(findQuote(["совсем другой текст"], "Погрешность ±2 %")).toBeNull();
});
