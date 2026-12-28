// What the search window does and where it goes: every place of the program and every deed by name, and by the words
// people use for it. The commands of the plugins stand among them; one of the same name brings its key and its deed.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Command, Text } from "../../app/plugin";
import { registry } from "../../app/registry-instance";
import { collapseAll } from "../../app/shell/folderTree";
import { sidebarStore } from "../../app/shell/sidebarRail";
import { inApp } from "../../app/shell/WindowControls";
import { tabs } from "../../app/tabs/store";
import { applyTheme, readTheme, resolveTheme } from "../../app/theme";
import type { IconName } from "../../ui/icons";
import { MOD } from "../../ui/platform";
import { personPage } from "../people/store";
import { useNeeds } from "../settings/needs";
import { addressOf, allows, type Need, PLACES, type Spot } from "../settings/places";
import { settingsWindow, useCorePlugin } from "../settings/store";
import { placeStore } from "../write/place";
import type { Page } from "./go";
import { begins } from "./lit";
import { findWindow } from "./store";
import "../settings/i18n/load";

export interface Action extends Command {
  /** A page of its own: it can be opened beside. */
  page?: Page;
  /** The place it stands in: «Настройки». */
  within?: string;
}

const NARROW = "(max-width: 60rem)";
const isDark = () => resolveTheme(readTheme()) === "dark";
const text = (ru: string, en: string): Text => ({ ru, en });

type More = Partial<Omit<Action, "id" | "title" | "icon">>;
const action = (id: string, title: Text, icon: Command["icon"], words: string, more: More): Action => ({
  id: `find.${id}`,
  title,
  icon,
  words,
  run: () => {},
  ...more,
});
const page = (to: string, search?: Page["search"]): More => ({ page: { to, search } });

const DO: Action[] = [
  action("new", text("Новая запись", "New record"), "note", "создать добавить написать create add", {
    keys: "N",
    run: () => placeStore.openQuick(),
  }),
  action("tab", text("Новая вкладка", "New tab"), "plus", "", {
    keys: `${MOD}T`,
    when: () => inApp,
    run: findWindow.openBeside,
  }),
  action("reopen", text("Вернуть вкладку", "Reopen closed tab"), "history", "закрытая вкладка undo", {
    when: () => inApp && tabs.get().closed.length > 0,
    run: () => void tabs.reopen(),
  }),
  action("dark", text("Тёмная тема", "Dark theme"), "theme", "тема ночь светлая вид dark light night", {
    on: isDark,
    run: () => applyTheme(isDark() ? "light" : "dark"),
  }),
  action(
    "sidebar",
    text("Свернуть панель", "Collapse sidebar"),
    "sidebar",
    "развернуть боковая колонка меню sidebar",
    { when: () => !window.matchMedia?.(NARROW).matches, run: sidebarStore.toggle },
  ),
  action("fold", text("Свернуть все папки", "Fold all folders"), "folder", "", {
    keys: "Shift+C",
    run: collapseAll,
  }),
];
const GO: Action[] = [
  action("home", text("Запись", "Capture"), "note", "главная домой home", page("/")),
  action(
    "map",
    text("Карта памяти", "Memory map"),
    "mapNodes",
    "граф связи graph",
    page("/", { view: "map" }),
  ),
  action("news", text("Новое", "New"), "bell", "уведомления вопросы news", page("/news")),
  action("documents", text("Документы", "Documents"), "file", "файлы pdf files", page("/documents")),
  action("records", text("Все записи", "All records"), "stack", "список list", page("/records")),
  action("drafts", text("Черновики", "Drafts"), "text", "", page("/drafts")),
  action("changes", text("Изменения", "Changes"), "history", "история history", {
    ...page("/changes"),
    keys: "G C",
  }),
  action("kinds", text("Виды записей", "Kinds of records"), "stack", "факт требование kinds", page("/kinds")),
  action("bundles", text("Подборки", "Collections"), "download", "экспорт списки", page("/bundles")),
  action("base", text("О кристалле", "About the crystal"), "crystal", "хранилище", page("/base")),
  action("people", text("Люди", "People"), "user", "", {
    when: personPage.enabled,
    run: () => settingsWindow.open("people"),
  }),
  action("settings", text("Настройки", "Settings"), "sliders", "параметры options preferences", {
    keys: `${MOD},`,
    run: () => settingsWindow.open(),
  }),
];
/** The words of the places of the settings; the pages behind them are found by their names. */
const PLACE_WORDS: Record<string, string> = {
  profile: "имя карточка name profile",
  storage: "хранилища обмен crystals",
  apps: "программы подключить адрес connect",
  keeper: "агент модель model catalyst",
  general: "язык версия language general",
  "general/dictation": "голос микрофон voice dictation",
  "general/keys": "сочетания горячие клавиши hotkeys keyboard",
};
/** These three commands stand here under other names. */
const RENAMED = ["amemo.capture", "amemo.new", "amemo.changes"];
/** What stands before anything is typed, and what of it is a page for a new tab. */
export const FIRST = ["find.new", "find.ask", "find.settings"];
export const FIRST_PAGES = ["find.home", "find.map", "find.news", "find.documents"];

/** ask: opens Catalyst's panel; none — he is not connected here. */
export function useActions(ask: (() => void) | null): Action[] {
  const { t } = useTranslation();
  const { met } = useNeeds();
  const map = useCorePlugin("map.home");
  return useMemo(() => {
    const own = met.has("home");
    const hidden = new Set([
      ...(own ? [] : ["find.documents", "find.drafts"]),
      ...(met.has("owner") ? [] : ["find.documents"]),
      ...(met.has("writes") ? [] : ["find.new", "find.home"]),
      ...(map ? [] : ["find.map"]),
    ]);
    const catalyst = action(
      "ask",
      text("Спросить Каталиста", "Ask Catalyst"),
      "catalyst",
      "вопрос помощь агент ask help",
      { run: () => ask?.() },
    );
    const settings = t("settings.title");
    const place = (spot: Spot, icon: IconName, title: string, needs?: readonly Need[]): Action[] => {
      const at = addressOf(spot);
      // «Люди» is a place of its own above
      if (!allows(met, needs) || at === "profile/people") return [];
      const section = spot.page && PLACES.find((x) => x.id === spot.section);
      return [
        action(`settings.${at}`, text(t(title), t(title)), icon, PLACE_WORDS[at] ?? "", {
          within: section ? `${settings} › ${t(section.title)}` : settings,
          run: () => settingsWindow.open(at),
        }),
      ];
    };
    const places = PLACES.filter((x) => allows(met, x.needs)).flatMap((x) => [
      ...place({ section: x.id }, x.icon, x.title),
      ...x.pages.flatMap((p) => place({ section: x.id, page: p.id }, x.icon, p.title, p.needs)),
    ]);
    const deeds = ask ? [...DO.slice(0, 1), catalyst, ...DO.slice(1)] : DO;
    const mine = [...deeds, ...GO].filter((x) => !hidden.has(x.id));
    const theirs = [...registry.commands.values()].filter((c) => !RENAMED.includes(c.id));
    const twin = (x: Action) => theirs.find((c) => c.title.ru === x.title.ru);
    const known = mine.map((x) => {
      const c = twin(x);
      return c ? { ...x, ...c, id: x.id, title: x.title, icon: x.icon, words: x.words } : x;
    });
    const names = new Set([...DO, ...GO, catalyst].map((x) => x.title.ru));
    return [...known, ...theirs.filter((c) => !names.has(c.title.ru)), ...places].filter(
      (x) => x.when?.() ?? true,
    );
  }, [ask, map, met, t]);
}

/** The letters begin a word of the name in either language, or of the other names from three letters on. Names that
 * begin with them stand first. */
export function findActions(all: readonly Action[], letters: string, lang: "ru" | "en"): Action[] {
  const s = letters.trim().toLowerCase();
  if (!s) return [...all];
  const names = (x: Action) => [x.title.ru, x.title.en, (s.length > 2 && x.words) || ""];
  const first = (x: Action) => (x.title[lang].toLowerCase().startsWith(s) ? 0 : 1);
  return all
    .filter((x) => names(x).some((name) => name && begins(name, s)))
    .sort((a, b) => first(a) - first(b));
}
