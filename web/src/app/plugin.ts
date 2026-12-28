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
  /** Есть ли команда здесь и сейчас; без него — есть всегда. */
  when?: () => boolean;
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
