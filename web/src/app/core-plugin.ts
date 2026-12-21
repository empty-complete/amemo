import { api, data } from "../api/client";
import { NeighbourhoodWidget, SourceWidget } from "../features/record/side";
import { settingsWindow } from "../features/settings/store";
import { DocumentsWidget } from "../features/source/DocumentsWidget";
import { placeStore } from "../features/write/place";
import { MOD } from "../ui/platform";
import type { Plugin } from "./plugin";

/** Ядро amemo — первый плагин оболочки: источник данных записей, команды и виджеты правой панели записи. */
export const corePlugin: Plugin = {
  id: "amemo",
  title: { ru: "Ядро amemo", en: "amemo core" },
  widgets: [
    {
      id: "documents",
      title: { ru: "Документы", en: "Documents" },
      slots: ["side"],
      component: DocumentsWidget,
    },
    { id: "source", title: { ru: "Источник", en: "Source" }, slots: ["side"], component: SourceWidget },
    {
      id: "map.record",
      title: { ru: "Окрестность", en: "Neighbourhood" },
      slots: ["side"],
      component: NeighbourhoodWidget,
      toggle: "map.record",
      panelClass: "side__panel--map",
    },
  ],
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
      id: "amemo.records",
      title: { ru: "Все записи", en: "All records" },
      run: ({ navigate }) => navigate("/records"),
    },
    {
      id: "amemo.capture",
      title: { ru: "Записать", en: "Write" },
      keys: `${MOD}N`,
      run: placeStore.openCapture,
    },
    {
      id: "amemo.new",
      title: { ru: "Полный редактор", en: "Full editor" },
      keys: "N",
      run: ({ navigate }) => navigate("/new"),
    },
    {
      id: "amemo.review",
      title: { ru: "Открыть проверку", en: "Open review" },
      keys: "G R",
      run: ({ navigate }) => navigate("/review"),
    },
    {
      id: "amemo.changes",
      title: { ru: "Открыть изменения", en: "Open changes" },
      keys: "G C",
      run: ({ navigate }) => navigate("/changes"),
    },
    {
      id: "amemo.kinds",
      title: { ru: "Виды атомов", en: "Atom types" },
      run: ({ navigate }) => navigate("/kinds"),
    },
    {
      id: "amemo.base",
      title: { ru: "О кристалле", en: "About this crystal" },
      run: ({ navigate }) => navigate("/base"),
    },
    {
      id: "amemo.settings",
      title: { ru: "Настройки", en: "Settings" },
      keys: `${MOD},`,
      run: () => settingsWindow.open(),
    },
  ],
};
