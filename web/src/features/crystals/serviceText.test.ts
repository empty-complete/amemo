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
    "вид «nosuchkind» неизвестен, заметка не перенесена",
  );
  // the place of a field in the program («items[0]») is dropped too
  expect(serviceText(t, "items[0]: kind 'nosuchkind': the loaded packs have no such code")).toBe(
    "вид «nosuchkind» неизвестен, заметка не перенесена",
  );
  expect(serviceText(t, "unknown_code")).toBe("в заметке код, которого нет в подключённых пакетах");
  expect(serviceText(t, "something new went wrong")).toBe(
    "служба не приняла заметку: причина в скопированном списке",
  );
});

test("the warnings of the Evernote export are shown in Russian", async () => {
  await i18n.changeLanguage("ru");
  const path = "Рабочий блокнот/20240117T100000Z Встреча; итоги";
  expect(
    serviceText(
      t,
      `${path}: another note of the notebook has the same created time and title — matched as «${path} (2)» by its order in the file`,
    ),
  ).toBe(`${path}: ещё одна заметка с той же датой и названием, добавлена отдельно`);
  expect(serviceText(t, "Личное.enex: a second notebook named «Личное» — read as «Личное (2)»")).toBe(
    "Личное.enex: второй блокнот «Личное», назван «Личное (2)»",
  );
  expect(serviceText(t, "Дом.enex: a resource of «Отпуск» is not read: the base64 data is cut short")).toBe(
    "Дом.enex: повреждённое вложение заметки «Отпуск» пропущено",
  );
  expect(serviceText(t, "Личное.enex: a resource of «Отпуск» is not read: over the limit of 9 bytes")).toBe(
    "Личное.enex: слишком большое вложение заметки «Отпуск» пропущено",
  );
  expect(serviceText(t, "Личное.enex: «Отпуск» is over 5242880 characters — not read")).toBe(
    "Личное.enex: слишком большая заметка «Отпуск» пропущена",
  );
});
