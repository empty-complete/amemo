import { latinFields } from "./bib";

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
