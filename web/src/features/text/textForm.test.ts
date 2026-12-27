import { tidied, tidy } from "./textForm";
import samples from "./textFormSamples.json";

// the same table amemo/textform.py is tested on (tests/test_textform.py), so both sides tidy a text alike
test.each(samples.samples)("tidies as the service does: $name", ({ in: text, out }) => {
  expect(tidy(text)).toBe(out);
  expect(tidy(out)).toBe(out); // a second run changes nothing
});

test("a text with too wide a line stays letter for letter", () => {
  const wide = "слово  ".repeat(3000);
  expect(tidy(wide)).toBe(wide);
});

test("only the text of a record is tidied, and a tidy one gives nothing to write", () => {
  const label = { ru: "Мачта  М-2" };
  const crooked = { label, body: { ru: "Трос  старый.", en: "Ok." }, description: { ru: "Сняли  весной." } };
  const next = { label, body: { ru: "Трос старый.", en: "Ok." }, description: { ru: "Сняли весной." } };
  expect(tidied(crooked)).toEqual(next);
  expect(tidied(next)).toBeNull();
});
