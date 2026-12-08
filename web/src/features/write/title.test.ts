import { TITLE_MAX, titleOf } from "./title";

test("a short first line is the title as written", () => {
  expect(titleOf("Garden  \nmore")).toBe("Garden  ");
  expect(titleOf("Купить хлеб")).toBe("Купить хлеб");
});

test("a long paragraph is cut at a word boundary with an ellipsis", () => {
  const text =
    "Проект с авто SMM, тут есть эта Идея https://x.com/coolerwave/status/2128110226737877317, конечно очень плохо изложена";
  const title = titleOf(text);
  expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
  expect(title.endsWith("…")).toBe(true);
  expect(text.startsWith(title.slice(0, -1).trimEnd())).toBe(true);
});

test("a single word longer than the limit is cut inside the word", () => {
  const title = titleOf("x".repeat(200));
  expect(title).toBe(`${"x".repeat(TITLE_MAX - 1)}…`);
});
