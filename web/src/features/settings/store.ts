// Окно настроек (как в Obsidian) и плагины ядра, которые можно выключить: состояние на этом устройстве.
import { useSyncExternalStore } from "react";

const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

let open: string | null = null;
/** How many times a place was asked for: asked for again, it is shown again. */
let asks = 0;

/** The settings with no place asked for: «Профиль» beside the menu, on a phone the menu alone. */
export const MENU = "menu";

/** Открыть окно настроек на месте (какие есть и куда ведут прежние имена — places.ts); null — закрыть. */
export const settingsWindow = {
  open(section: string = MENU) {
    // the window is open and no place is named (Ctrl+,): the person stays where they are
    if (section === MENU && open !== null) return;
    open = section;
    asks += 1;
    emit();
  },
  close() {
    open = null;
    emit();
  },
};

/** The page «Атомы › Виды › Мои виды»: settingsWindow.open(MY_KINDS). */
export const MY_KINDS = "kinds/mine";

/** «Кристаллы» with the ontology wizard of the main crystal open on «Мои виды»: own kinds go into a crystal there. */
export const ONTOLOGY_LIBRARY = "storage/library";

/** «Кристаллы» with «Команда» of one cloud crystal open: settingsWindow.open(teamOf(id)). */
export const teamOf = (crystal: string) => `storage/team/${crystal}`;

/** «Каталист › Команда» (the command /team): settingsWindow.open(CATALYST_TEAM). */
export const CATALYST_TEAM = "keeper/team";

/** «Приложения» scrolled to the block «Облачные чаты» (the status-bar cloud icon). */
export const CLOUD_CHATS = "connections/cloud";

// ?settings=раздел — открыть окно на разделе (ссылка из amemo project trust); параметр не остаётся в адресе
if (typeof window !== "undefined") {
  const url = new URL(window.location.href);
  const asked = url.searchParams.get("settings");
  if (asked && /^[a-z/]{1,40}$/.test(asked)) {
    open = asked;
    url.searchParams.delete("settings");
    window.history.replaceState(window.history.state, "", url);
  }
}

export const useSettingsWindow = () => useSyncExternalStore(subscribe, () => open);
export const useSettingsAsks = () => useSyncExternalStore(subscribe, () => asks);

/** Плагины ядра — части экрана, которые выключаются в настройках; граф («карта») — тоже плагин. */
export const CORE_PLUGINS = ["map.home", "map.record"] as const;
export type CorePlugin = (typeof CORE_PLUGINS)[number];

const KEY = "amemo.core.off";
const readOff = (): Set<string> => {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
};
let off = readOff();

export function setCorePlugin(id: CorePlugin, on: boolean) {
  off = new Set(off);
  if (on) off.delete(id);
  else off.add(id);
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...off]));
  } catch {
    // без хранилища выбор живёт до перезагрузки
  }
  emit();
}

/** Включён ли плагин ядра (по умолчанию — да). */
export const useCorePlugin = (id: CorePlugin) => useSyncExternalStore(subscribe, () => !off.has(id));

/** Выключенные плагины ядра — для мест, где виджеты отбираются по своему переключателю (Widget.toggle). */
export const useCoreOff = () => useSyncExternalStore(subscribe, () => off as ReadonlySet<string>);
