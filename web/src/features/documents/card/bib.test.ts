import { latinFields, nameOnly, referenceText } from "./bib";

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

test("the Latin fields are offered to a card that is not in English, and always when it has them", () => {
  expect(latinFields({ title: "Ветер" }, {})).toEqual(["author", "title"]);
  expect(latinFields({ title: "Wind", language: "de" }, {})).toEqual(["author", "title"]);
  expect(latinFields({ title: "Wind" }, {})).toEqual([]);
  expect(latinFields({ title: "Wind", language: "en-GB" }, {})).toEqual([]);
  // what a registry answered beside them: its journal is offered too, its DOI has no Latin form
  const answer = { "container-title": "Journal", DOI: "10.1/a" };
  expect(latinFields({ title: "Ветер", language: "ru" }, answer)).toEqual([
    "author",
    "title",
    "container-title",
  ]);
});
