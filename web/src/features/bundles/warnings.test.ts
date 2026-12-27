import { i18n } from "../../app/i18n";
import { bundleWarnings } from "./warnings";

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

test("the service's sentences are shown in Russian, the same ones once; an unknown one stays", async () => {
  await i18n.changeLanguage("ru");
  expect(
    bundleWarnings(t, [
      "packs of kinds from the bundle are installed: glass, climate",
      "obj:1: file 'СП 20.pdf' is already in the crystal as obj:2 — sources of the bundle refer to it",
      "obj:3: file 'СП 50.pdf' is already in the crystal as obj:4 — sources of the bundle refer to it; versions [2, 3], which sources do not refer to and the crystal does not have, are not carried over",
      "atm:1: locally deprecated — the bundle does not change it: retiring is decided here",
      "atm:2: locally superseded — the bundle does not change it: retiring is decided here",
      "atm:3: the folder 'а/-' is not set: folder 'а/-': «-» means «no folder» and cannot be a folder name",
      "concept unit.x: the unit 'q' is not a UCUM code — skipped",
      "atm:4: sources[0]: own check against the file — no_file",
      "atm:4: sources[1]: own check against the file — not_found",
      "obj:5: the file of version 2 is not kept — the store has no copy of version 1 and the documents folder is unavailable; sources of this version will stay without a file",
      "obj:5: the path docs/a.pdf already belongs to the object obj:6 — it stays with it",
      "something new",
    ]),
  ).toEqual([
    "Добавлены пакеты видов: glass, climate",
    "Источник уже есть в кристалле: СП 20.pdf",
    "Источник уже есть в кристалле: СП 50.pdf. Не вошли версии: 2, 3",
    "Запись здесь устарела и останется такой · 2",
    "Папка «а/-» не подходит, запись — без папки",
    "Величина «unit.x» не добавлена",
    "Файла нет, цитата не проверена",
    "Цитата не подтвердилась по файлу",
    "Файл версии 2 не сохранён: нет папки документов",
    "Файл уже у другого источника: docs/a.pdf",
    "something new",
  ]);
});
