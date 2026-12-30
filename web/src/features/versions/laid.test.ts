import type { VersionMergePreview } from "../../api/queries/versions";
import { fragment, laidOut } from "./laid";

const HEAD = "| Узел | Срок |\n|---|---|\n";
const ROW = "| Блок | 3 года |";
const place = { id: "p1", field: "body", mine: ROW, other: "| Блок | 4 года |" };
const preview = (texts: object, body: object) =>
  ({ places: [place], texts, result: { payload: { body } } }) as unknown as VersionMergePreview;

test("a piece that goes on in a table is drawn under the head of that table", () => {
  const pieces = [{ text: `Сроки\n\n${HEAD}| Трос | 5 лет |` }, { id: "p1" }, { text: "\nКонец" }];
  const [text] = laidOut(preview({ "body.ru": pieces }, { ru: "Сроки" }), "ru");
  expect(text?.pieces.map((x) => x.head)).toEqual(["", HEAD, HEAD]);
  expect(text?.pieces[1]?.place).toBe(place);
  expect(fragment(ROW, HEAD)).toBe(HEAD + ROW);
  // what is no row stands as it is; of a row that is not there only the head is left
  expect(fragment("\nКонец", HEAD)).toBe("Конец");
  expect(fragment("", HEAD)).toBe(HEAD);
});

test("a text in another language stands there only when something in it is to be chosen", () => {
  const both = { ru: "Трос", en: "Rope" };
  const shown = (texts: object) => laidOut(preview(texts, both), "ru").map((x) => [x.slot, x.here]);
  expect(shown({ "body.ru": [{ id: "p1" }], "body.en": [{ text: "Rope" }] })).toEqual([["ru", true]]);
  expect(shown({ "body.en": [{ id: "p1" }] })).toEqual([
    ["ru", true],
    ["en", false],
  ]);
});
