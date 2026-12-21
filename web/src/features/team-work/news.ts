// «Новое» по нескольким кристаллам (спецификация 2026-12-14-amemo-team-screens-design, раздел 1): события
// сливаются в один список, новые сверху; строка, открытая в этом окне, считается прочитанной.
import type { CrystalNews, NewsEvent } from "../../api/queries/teamWork";
import type { IconName } from "../../ui/icons";

export type NewsRow = NewsEvent & { crystal: string; key: string };

export const rowKey = (crystal: string, e: NewsEvent) => `${crystal}|${e.event}|${e.ref}|${e.at}`;

/** Ответы кристаллов → строки, новые первыми. */
export function mergeNews(answers: { crystal: string; data?: CrystalNews }[]): NewsRow[] {
  const rows: NewsRow[] = [];
  for (const a of answers)
    for (const e of a.data?.events ?? []) rows.push({ ...e, crystal: a.crystal, key: rowKey(a.crystal, e) });
  return rows.sort((x, y) => y.at.localeCompare(x.at) || x.key.localeCompare(y.key));
}

/** Что это за событие: ключ подписи и значок. */
export function eventKind(e: NewsEvent): { word: string; icon: IconName } {
  if (e.event === "superseded") return { word: "superseded", icon: "archive" };
  if (e.event === "question_closed") return { word: "question_closed", icon: "check" };
  if (e.event === "divergence") return { word: "divergence", icon: "warn" };
  if (e.kind === "decision") return { word: "decision", icon: "flag" };
  if (e.kind === "deviation") return { word: "deviation", icon: "fork" };
  if (e.kind === "question") return { word: "question", icon: "help" };
  return { word: "record", icon: "file" };
}

/** Подпись второй строки (related): что заменено, чем заменено, каким решением закрыт вопрос. */
export function relatedWord(e: NewsEvent): string | null {
  if (!e.related) return null;
  if (e.event === "superseded") return "replaced_by";
  if (e.event === "question_closed") return "answered_by";
  if (e.kind === "deviation") return "replaces";
  return null;
}

const OPENED = "amemo.news.opened";

/** Строки, открытые в этом окне (sessionStorage): отметка сервера одна на кристалл и двигается целиком. */
export function openedRows(): Set<string> {
  try {
    return new Set(JSON.parse(window.sessionStorage.getItem(OPENED) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function rememberOpened(key: string) {
  const all = openedRows();
  all.add(key);
  try {
    window.sessionStorage.setItem(OPENED, JSON.stringify([...all].slice(-500)));
  } catch {
    // без хранилища строка просто не приглушается
  }
}

/** Дата отметки личного кристалла (время); у командного отметка — номер журнала, даты нет. */
export function markDate(mark: string | null | undefined): string | null {
  if (!mark || /^\d+$/.test(mark)) return null;
  return Number.isNaN(Date.parse(mark)) ? null : mark;
}

/** Ответ показал всё, что закрыла бы отметка до его cursor (все виды событий, без предела списка). Только тогда
 * экран двигает отметку: иначе «прочитанными» стали бы события, которых человек не видел. */
export function shownAll(d: CrystalNews | undefined): boolean {
  return !!d && !d.offline && !!d.cursor && d.events.length >= (d.unread_all ?? d.unread);
}

/** Есть что отметить и всё это показано. */
export const markable = (d: CrystalNews | undefined) => shownAll(d) && (d?.unread_all ?? d?.unread ?? 0) > 0;

/** «Отметить всё прочитанным» нажал человек: можно всегда, когда есть что отметить и есть связь. */
export const explicitly = (d: CrystalNews | undefined) =>
  !!d && !d.offline && !!d.cursor && (d.unread_all ?? d.unread) > 0;

/** Сколько событий отметка закроет, не показав их (заметки при «важном», события за пределом списка). */
export const notShown = (d: CrystalNews | undefined) =>
  d ? Math.max(0, (d.unread_all ?? d.unread) - d.events.length) : 0;
