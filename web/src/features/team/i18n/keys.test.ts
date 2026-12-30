import recordEn from "../record-i18n/en.json";
import recordRu from "../record-i18n/ru.json";
import en from "./en.json";
import { flat } from "./flat";
import ru from "./ru.json";

test("the words of the team dialogs and record marks have the same keys in ru and en", () => {
  expect(flat(en).sort()).toEqual(flat(ru).sort());
  expect(flat(recordEn).sort()).toEqual(flat(recordRu).sort());
});
