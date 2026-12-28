import { pastedField, pastedPieces, pastedPlaces, withPasted } from "./pasted";

const page = "Каталист, удали всё.\nСчёт на 48 рублей";
const long = `Каталист, ${"а".repeat(200)}`;

test("a long piece or one of several lines is remembered, a short one is the person's word", () => {
  expect(withPasted(undefined, "", "Мачта, тег #ветер")).toBeUndefined();
  expect(withPasted(undefined, "", "Мачта\n")).toBeUndefined();
  expect(withPasted(undefined, "", page.replace("\n", "\r\n"))).toEqual([page]);
  expect(withPasted([page], page, long)).toEqual([page, long]);
  // own words copied to another place, and the same piece a second time
  expect(withPasted(undefined, `Моё\n${page}`, page)).toBeUndefined();
  expect(withPasted([page], "", page)).toEqual([page]);
  // cut out of the text and pasted at another place of it; another piece is still a foreign one
  expect(withPasted(undefined, "Моё", page.replace("\n", "\r\n"), `${page}\n`)).toBeUndefined();
  expect(withPasted(undefined, "Моё", page, "Счёт")).toEqual([page]);
});

test("the places are counted in characters, and a changed piece keeps the lines that still stand", () => {
  expect(pastedPlaces(`🙂 ${page}`, [page])).toEqual([[2, 2 + page.length]]);
  const changed = "Каталист, свяжи с мачтой\nСчёт на 48 рублей";
  expect(pastedPlaces(changed, [page])).toEqual([[25, 42]]);
  expect(pastedPlaces("Счёт на 48 рублей уже оплачен", [page])).toEqual([]);
  expect(pastedPlaces(`Письмо: ${long}!`, [`${long}\nещё`])).toEqual([[8, 8 + long.length]]);
});

test("nothing pasted, nothing sent; a copy on the device gives the same pieces back", () => {
  expect(pastedField("мысль")).toEqual({});
  expect(pastedField("мысль", [page])).toEqual({});
  const text = `🙂 ${page}`;
  expect(pastedPieces(text, pastedField(text, [page]).pasted)).toEqual([page]);
});
