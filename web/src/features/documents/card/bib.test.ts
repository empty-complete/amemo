import { nameOnly, referenceText } from "./bib";

test("a card with only the label the service gave knows only the file name", () => {
  expect(nameOnly({ type: "document", "citation-key": "wind-facade" })).toBe(true);
  expect(nameOnly({ type: "document", "citation-key": "wind-facade", title: "Wind" })).toBe(false);
});

test("an author ending with an initial gets one full stop before the title", () => {
  const text = referenceText({
    type: "article-journal",
    "citation-key": "wind",
    author: [
      { family: "Иванов", given: "Пётр" },
      { family: "Smith", given: "Adam" },
    ],
    title: "Ветровая нагрузка",
  });
  expect(text).toBe("Иванов П., Smith A. Ветровая нагрузка");
});
