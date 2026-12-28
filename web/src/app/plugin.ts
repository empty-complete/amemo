import type { IconName } from "../ui/icons";

export type Lang = "ru" | "en";
export type Text = Record<Lang, string>;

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

/** Плагин регистрирует в оболочке команды и источники данных. Ядро amemo — первый плагин. */
export interface Plugin {
  id: string;
  title?: Text;
  commands?: Command[];
  dataSources?: DataSource[];
}
