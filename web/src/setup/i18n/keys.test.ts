import appsEn from "../../features/connections/i18n/en.json";
import appsRu from "../../features/connections/i18n/ru.json";
import en from "./en.json";
import ru from "./ru.json";

const flat = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]));

test("мастер: ru и en имеют одинаковые ключи, имена совпадают со страницей «Приложения»", () => {
  expect(flat(en).sort()).toEqual(flat(ru).sort());
  expect(appsEn.apps.name).toMatchObject(en.agents.name);
  expect(appsRu.apps.name).toMatchObject(ru.agents.name);
});
