import chatEn from "../features/chat/i18n/en.json";
import chatRu from "../features/chat/i18n/ru.json";
import crystalsEn from "../features/crystals/i18n/en.json";
import crystalsRu from "../features/crystals/i18n/ru.json";
import keeperEn from "../features/keeper/i18n/en.json";
import keeperRu from "../features/keeper/i18n/ru.json";
import en from "./en.json";
import ru from "./ru.json";

const flat = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]));

test("ru и en имеют одинаковые ключи", () => {
  expect(flat(en).sort()).toEqual(flat(ru).sort());
  expect(flat(keeperEn).sort()).toEqual(flat(keeperRu).sort());
  expect(flat(chatEn).sort()).toEqual(flat(chatRu).sort());
  expect(flat(crystalsEn).sort()).toEqual(flat(crystalsRu).sort());
  const keys = [en, keeperEn, chatEn, crystalsEn].flatMap((bundle) => flat(bundle));
  expect(new Set(keys).size).toBe(keys.length);
});
