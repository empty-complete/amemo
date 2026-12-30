import { i18n } from "../app/i18n";

type IssueLike = { code?: string; message?: string; severity?: string };

/** Коды, у которых после «: » в тексте службы стоят данные (числа, путь, цитата) — их оставляем как есть. */
export const TAIL = new Set([
  "schema",
  "record_error",
  "source_unresolved",
  "source_error",
  "number_not_found",
  "edition_filled",
  "quote_fuzzy",
  "conflict",
  "related",
]);

const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;
/** Текст уже по-русски: правило шаблона из пакета или служба прежней версии. */
export const russian = (s: string) => count(s, /[А-Яа-яЁё]/g) > count(s, /[A-Za-z]/g);

/** Замечание автопроверки на языке интерфейса. Служба пишет замечания по-английски — так их читают агенты и
 * журналы; в русском интерфейсе показываем свой перевод по постоянному code. Перевода нет — текст службы. */
export function issueText(issue: IssueLike): string {
  const message = issue.message ?? "";
  // Both field-rule codes can carry an author's instruction, selected by the service using Accept-Language.
  if (message && (issue.code === "template" || issue.code === "ucum")) return message;
  if (i18n.language !== "ru" || !issue.code || russian(message)) return message;
  const own = i18n.t(`issue.code.${issue.code}`, { defaultValue: "" });
  if (!own) return message;
  const at = TAIL.has(issue.code) ? message.indexOf(": ") : -1;
  return at < 0 ? own : `${own}: ${message.slice(at + 2)}`;
}

/** Одна строка об отказе проверки — туда, где полей с подсветкой нет (окно быстрой записи): первое нарушение.
 * Предупреждения приходят в том же списке, и раньше него тоже, но отклоняют не они. */
export function rejectedText(issues: IssueLike[]): string {
  const cause = issues.find((i) => i.severity === "violation") ?? issues[0];
  return i18n.t("issue.rejected", { first: cause ? issueText(cause) : "" });
}
