import { tidy } from "./textForm";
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
