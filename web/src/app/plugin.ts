import type { ComponentType } from "react";
import type { IconName } from "../ui/icons";

export type Lang = "ru" | "en";
export type Text = Record<Lang, string>;
/** Места в раскладке экрана, куда оболочка ставит виджеты. */
export type Slot = "main" | "side" | "rail" | "bottom";

export interface WidgetProps {
  recordRef?: string;
  params?: Record<string, string>;
}

/** Виджет: часть экрана с объявленным контрактом (разд. 7.2 спецификации). Место side — вкладка правой панели
 * записи: плагин добавляет свою вкладку, не трогая оболочку. */
export interface Widget {
  id: string;
  title: Text;
  slots: Slot[];
  component: ComponentType<WidgetProps>;
  /** Переключатель «Плагины ядра» в настройках: выключен — виджета нет; без него виджет всегда на месте. */
  toggle?: string;
  /** Класс панели виджета в своём месте (например, граф — на всю высоту без отступов). */
  panelClass?: string;
}

export interface CommandContext {
  navigate: (to: string) => void;
}

/** Команда палитры и клавиш. */
export interface Command {
  id: string;
  title: Text;
  keys?: string;
  /** Знак строки в окне поиска; catalyst — рисунок Каталиста. */
  icon?: IconName | "catalyst";
  /** Другие слова, по которым команду находят, на обоих языках: «тема ночь dark night». */
  words?: string;
  /** Есть ли команда здесь и сейчас; без него — есть всегда. */
  when?: () => boolean;
  /** Можно ли нажать сейчас: нельзя — строка бледная; без него — можно. */
  enabled?: () => boolean;
  /** Команда-переключатель: включено ли сейчас то, что она меняет. */
  on?: () => boolean;
  run: (ctx: CommandContext) => void | Promise<void>;
}

/** Источник данных: адаптер к контракту службы (amemo, позже asearch). */
export interface DataSource {
  id: string;
  kind: "records" | "files" | "graph";
  /** author — whose records (all, mine, agents, keeper, ai); a source without authorship ignores it. */
  search: (
    q: string,
    opts?: { author?: "all" | "mine" | "agents" | "keeper" | "ai" },
  ) => Promise<{ items: unknown[] }>;
}

/** Плагин регистрирует в оболочке виджеты, команды и источники данных. Ядро amemo — первый плагин. */
export interface Plugin {
  id: string;
  title?: Text;
  widgets?: Widget[];
  commands?: Command[];
  dataSources?: DataSource[];
}
