// Слова приложения, частые вопросы и первые вопросы чата — из одного файла amemo/agents/glossary.json: его же читает
// служба (системный текст Каталиста, первые вопросы по состоянию кристалла). Здесь — только выбор языка.
import data from "../../../../amemo/agents/glossary.json";

export type Lang = "ru" | "en";
export type Term = {
  id: string;
  term: string;
  forms: string[];
  what: string;
  use: string;
};
export type Question = { id: string; q: string; a: string };
export type StarterId = keyof typeof data.starters;
export type Task = "ask" | "statistics" | "organize" | "duplicates";

export const langOf = (language: string): Lang =>
  language.startsWith("en") ? "en" : "ru";

export function terms(lang: Lang): Term[] {
  return data.terms.map((t) => ({ id: t.id, ...t[lang] }));
}

export function questions(lang: Lang): Question[] {
  return data.questions.map((q) => ({ id: q.id, ...q[lang] }));
}

export function starter(
  id: string,
  lang: Lang,
): { text: string; task: Task } | null {
  const s = (
    data.starters as Record<string, { task: string; ru: string; en: string }>
  )[id];
  return s ? { text: s[lang], task: s.task as Task } : null;
}
