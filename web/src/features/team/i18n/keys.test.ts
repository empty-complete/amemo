import en from "./en.json";
import { flat } from "./flat";
import ru from "./ru.json";

test("the words of the team dialogs have the same keys in ru and en", () => {
  expect(flat(en).sort()).toEqual(flat(ru).sort());
});
