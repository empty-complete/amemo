import { i18n } from "../../app/i18n";
import { bundleWarnings } from "./warnings";

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

test("the service's sentences are shown in Russian, the same ones once; an unknown one stays", async () => {
  await i18n.changeLanguage("ru");
  expect(
    bundleWarnings(t, [
      "packs of kinds from the bundle are installed: glass, climate",
      "obj:1: file 'СП 20.pdf' is already in the crystal as obj:2 — sources of the bundle refer to it",
      "atm:1: locally deprecated — the bundle does not change it: retiring is decided here",
      "atm:2: locally superseded — the bundle does not change it: retiring is decided here",
      "atm:3: the folder 'а/-' is not set: folder 'а/-': «-» means «no folder» and cannot be a folder name",
      "concept unit.x: the unit 'q' is not a UCUM code — skipped",
      "something new",
    ]),
  ).toEqual([
    "Добавлены пакеты видов: glass, climate",
    "Источник уже есть в кристалле: СП 20.pdf",
    "Запись здесь устарела и останется такой · 2",
    "Папка «а/-» не подходит, запись — без папки",
    "Величина «unit.x» не добавлена",
    "something new",
  ]);
});
