import { nameOnly } from "./bib";

test("a card with only the label the service gave knows only the file name", () => {
  expect(nameOnly({ type: "document", "citation-key": "wind-facade" })).toBe(true);
  expect(nameOnly({ type: "document", "citation-key": "wind-facade", title: "Wind" })).toBe(false);
});
