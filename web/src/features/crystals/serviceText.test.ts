import { i18n } from "../../app/i18n";
import "./i18n/load";
import { serviceText } from "./serviceText";

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

test("the service's English sentences are shown in Russian, the check's code is dropped", async () => {
  await i18n.changeLanguage("ru");
  expect(serviceText(t, "Заметки/А.md: the folder is deeper than 8 levels — placed into а/б/в")).toBe(
    "Заметки/А.md: папка глубже 8 уровней, заметка — в а/б/в",
  );
  expect(serviceText(t, "unknown_code: kind 'nosuchkind': the loaded packs have no such code")).toBe(
    "вида «nosuchkind» нет в подключённых пакетах",
  );
  // the place of a field in the program («items[0]») is dropped too
  expect(serviceText(t, "items[0]: kind 'nosuchkind': the loaded packs have no such code")).toBe(
    "вида «nosuchkind» нет в подключённых пакетах",
  );
  expect(serviceText(t, "unknown_code")).toBe("в заметке код, которого нет в подключённых пакетах");
  expect(serviceText(t, "something new went wrong")).toBe(
    "служба не приняла заметку: причина в скопированном списке",
  );
});
