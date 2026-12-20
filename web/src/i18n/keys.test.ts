import keeperEn from "../features/keeper/i18n/en.json";
import keeperRu from "../features/keeper/i18n/ru.json";
import en from "./en.json";
import ru from "./ru.json";

const flat = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]));

test("ru и en имеют одинаковые ключи", () => {
  expect(flat(en).sort()).toEqual(flat(ru).sort());
  expect(flat(keeperEn).sort()).toEqual(flat(keeperRu).sort());
  const shared = new Set(flat(en));
  expect(flat(keeperEn).filter((key) => shared.has(key))).toEqual([]);
});
