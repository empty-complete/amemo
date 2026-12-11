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

/** Открыть окно настроек на разделе (по умолчанию — «Профиль»); null — закрыть. */
export const settingsWindow = {
  open(section = "profile") {
    open = section;
    emit();
  },
  close() {
    open = null;
    emit();
  },
};

/** The page «Мои виды» inside «Виды атомов»: settingsWindow.open(MY_KINDS). */
export const MY_KINDS = "kinds/mine";

export const useSettingsWindow = () => useSyncExternalStore(subscribe, () => open);

/** Плагины ядра — части экрана, которые выключаются в настройках; граф («карта») — тоже плагин. */
export const CORE_PLUGINS = ["map.home", "map.record", "map.entity"] as const;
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
