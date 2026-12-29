import { api, data } from "../api/client";
import { personPage } from "../features/people/store";
import { settingsWindow } from "../features/settings/store";
import { placeStore } from "../features/write/place";
import type { Plugin } from "./plugin";
import { quit } from "./quit";
import { foldColumn } from "./shell/fold";
import { collapseAll, folderMaker } from "./shell/folderTree";
import { sidebarStore } from "./shell/sidebarRail";
import { inApp } from "./shell/WindowControls";
import { widthNow } from "./shell/width";
import { shortcuts as k } from "./shortcuts";
import { newTab, reopenTab } from "./tabs/deeds";
import { tabs } from "./tabs/store";
import { isDark, toggleTheme } from "./theme";
import { zoom } from "./zoom";

/** Ядро amemo — первый плагин оболочки: источник данных записей и команды. */
export const corePlugin: Plugin = {
  id: "amemo",
  title: { ru: "Ядро amemo", en: "amemo core" },
  dataSources: [
    {
      id: "amemo.records",
      kind: "records",
      search: async (qs, opts) => {
        const author = opts?.author && opts.author !== "all" ? opts.author : undefined;
        const r = data(await api.GET("/search", { params: { query: { q: qs, limit: 10, author } } }));
        return { items: r.items };
      },
    },
  ],
  commands: [
    {
      id: "amemo.capture",
      title: { ru: "Быстрая запись", en: "Quick note" },
      icon: "note",
      words: "запомнить мысль remember capture",
      keys: k.capture.keys,
      run: placeStore.openCapture,
    },
    {
      id: "amemo.new",
      title: { ru: "Новая запись", en: "New record" },
      icon: "pencil",
      words: "создать добавить написать редактор create add write editor",
      keys: k.full.keys,
      run: () => placeStore.openQuick(),
    },
    {
      id: "amemo.tab",
      title: { ru: "Новая вкладка", en: "New tab" },
      icon: "plus",
      words: "открыть страница open page",
      keys: k.fresh.keys,
      when: () => inApp,
      run: newTab,
    },
    {
      id: "amemo.tab.back",
      title: { ru: "Вернуть вкладку", en: "Reopen closed tab" },
      icon: "history",
      words: "закрытая страница открыть снова closed page again",
      keys: k.reopen.keys,
      when: () => inApp && !!tabs.get().closed.length,
      run: reopenTab,
    },
    {
      id: "amemo.folder",
      title: { ru: "Новая папка", en: "New folder" },
      icon: "folder",
      words: "создать добавить create add",
      when: folderMaker.can,
      run: folderMaker.run,
    },
    {
      id: "amemo.dark",
      title: { ru: "Тёмная тема", en: "Dark theme" },
      icon: "theme",
      words: "тема ночь светлая вид dark light night look",
      on: isDark,
      run: toggleTheme,
    },
    {
      id: "amemo.sidebar",
      title: { ru: "Свернуть панель", en: "Collapse sidebar" },
      icon: "sidebar",
      words: "развернуть боковая колонка expand column",
      keys: k.fold.keys,
      on: () => widthNow() === "wide" && sidebarStore.get(),
      run: foldColumn,
    },
    {
      id: "amemo.collapse",
      title: { ru: "Свернуть все папки", en: "Collapse all folders" },
      icon: "folder",
      words: "дерево библиотека tree library fold",
      keys: k.folders.keys,
      run: collapseAll,
    },
    {
      id: "amemo.bigger",
      title: { ru: "Крупнее", en: "Zoom in" },
      icon: "plus",
      words: "масштаб размер увеличить size larger",
      when: () => inApp,
      run: () => zoom.step(1),
    },
    {
      id: "amemo.smaller",
      title: { ru: "Мельче", en: "Zoom out" },
      icon: "minus",
      words: "масштаб размер уменьшить size smaller",
      when: () => inApp,
      run: () => zoom.step(-1),
    },
    {
      id: "amemo.quit",
      title: { ru: "Выйти из amemo", en: "Quit amemo" },
      icon: "close",
      words: "закрыть выход программа exit close",
      when: () => inApp,
      run: quit,
    },
    {
      id: "amemo.news",
      title: { ru: "Новое", en: "New" },
      icon: "bell",
      words: "уведомления вопросы news",
      keys: k.news.keys,
      run: ({ navigate }) => navigate("/news"),
    },
    {
      id: "amemo.records",
      title: { ru: "Все записи", en: "All records" },
      icon: "stack",
      words: "список list",
      run: ({ navigate }) => navigate("/records"),
    },
    {
      id: "amemo.changes",
      title: { ru: "Изменения", en: "Changes" },
      icon: "history",
      words: "история history",
      keys: k.changes.keys,
      run: ({ navigate }) => navigate("/changes"),
    },
    {
      id: "amemo.kinds",
      title: { ru: "Виды записей", en: "Record kinds" },
      icon: "stack",
      words: "факт требование шаблоны types templates",
      run: () => settingsWindow.open("kinds"),
    },
    {
      id: "amemo.base",
      title: { ru: "Служебные сведения", en: "Service details" },
      icon: "crystal",
      words: "о кристалле about this crystal хранилище",
      run: () => settingsWindow.open("storage/service"),
    },
    // only the person of their own app has the section
    {
      id: "amemo.people",
      title: { ru: "Люди", en: "People" },
      icon: "user",
      when: personPage.enabled,
      run: () => settingsWindow.open("people"),
    },
    {
      id: "amemo.settings",
      title: { ru: "Настройки", en: "Settings" },
      icon: "sliders",
      words: "параметры options preferences",
      keys: k.settings.keys,
      run: () => settingsWindow.open(),
    },
  ],
};
