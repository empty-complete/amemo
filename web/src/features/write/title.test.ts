import { TITLE_MAX, titleOf } from "./title";

test("the owner's example: the first sentence, a URL as its domain, cut at a word boundary", () => {
  const text =
    "Проект с авто SMM, тут есть эта Идея https://x.com/coolerwave/status/2128110226737877317, конечно очень плохо изложена, но просто чтобы было. А так мне об этом сказал Глеб…";
  expect(titleOf(text)).toBe("Проект с авто SMM, тут есть эта Идея x.com, конечно очень плохо изложена, но…");
});

test("a short sentence is the title; a period at the end is dropped", () => {
  expect(titleOf("Купить хлеб")).toBe("Купить хлеб");
  expect(titleOf("Регулярность важнее объёма. Проверено на себе")).toBe("Регулярность важнее объёма");
  expect(titleOf("Garden  \nmore")).toBe("Garden");
});

test("a question keeps its question mark", () => {
  expect(titleOf("Как назвать заметку? Подумать позже")).toBe("Как назвать заметку?");
});

test("an explicit title: a # heading or a first line followed by a blank line", () => {
  expect(titleOf("# Привычки чтения\nТекст. Ещё текст")).toBe("Привычки чтения");
  expect(titleOf("Длинная первая строка. С точкой внутри\n\nтело")).toBe(
    "Длинная первая строка. С точкой внутри",
  );
});

test("tokens and Markdown become plain words", () => {
  expect(titleOf("Созвон с @Глеб и @[[Анна Петрова]] про #смм")).toBe("Созвон с Глеб и Анна Петрова про смм");
  expect(titleOf("Про +[[Точка росы]] и [[Точка росы|росу]] зимой")).toBe("Про Точка росы и росу зимой");
  expect(titleOf("**Важно** _проверить_ крепления")).toBe("Важно проверить крепления");
  expect(titleOf("> цитата из книги")).toBe("цитата из книги");
  expect(titleOf("- пункт списка")).toBe("пункт списка");
});

test("a colon stays only between digits", () => {
  expect(titleOf("Итог: всё готово")).toBe("Итог всё готово");
  expect(titleOf("Начало: в 8:00. Сверить")).toBe("Начало в 8:00");
  expect(titleOf("# 12:34:56 / ١:٢")).toBe("12:34:56 ١:٢");
  expect(titleOf("A:2 3:B 4: 5 6::7")).toBe("A 2 3 B 4 5 6 7");
  expect(titleOf("a/b \\ c ^ d | e")).toBe("a b c d e");
});

test("a link alone gives its domain; a file alone gives its name", () => {
  expect(titleOf("https://www.youtube.com/watch?v=abc")).toBe("youtube.com");
  expect(titleOf("", "отчёт.pdf")).toBe("отчёт.pdf");
});

test("a single word longer than the limit is cut inside the word", () => {
  const title = titleOf("x".repeat(200));
  expect(title).toBe(`${"x".repeat(TITLE_MAX - 1)}…`);
});

test("no trailing punctuation before the ellipsis", () => {
  const title = titleOf(`${"слово ".repeat(12)}конец, ${"ещё ".repeat(20)}`);
  expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
  expect(title).not.toMatch(/[.,;:]…$/u);
});
