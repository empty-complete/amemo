// Переход из общей формы новой записи в форму отклонения (выбор вида «Отклонение»): «было» — только запись, рядом с
// которой начали (related), «о чём» новой записи — «К чему относится», набранный текст — «Что не так». Текст не
// уходит в адрес: он ждёт форму здесь, один раз.

export type DeviationStart = { was?: string; about?: string; failed?: string };

/** Что переносится из общей формы: about — не «было» (это узел или объект, о котором запись), а «к чему относится». */
export function deviationStartFrom(o: {
  related?: string;
  about?: string;
  draft: { label: string; body: string };
}): DeviationStart {
  const failed = o.draft.body.trim() || o.draft.label.trim() || undefined;
  return { was: o.related, about: o.about, failed };
}

let waiting: string | undefined;

/** Отдать текст «Что не так» форме отклонения. */
export function handOver(failed: string | undefined) {
  waiting = failed;
}

/** Забрать текст (один раз). */
export function takeOver(): string | undefined {
  const out = waiting;
  waiting = undefined;
  return out;
}

/** Открытые формы отклонения: набранное в них есть только на экране. */
const open = new Set<() => void>();

/** Форма говорит, как отложить её текст; возвращённый вызов — форма закрылась. */
export function holdForm(keep: () => void): () => void {
  open.add(keep);
  return () => {
    open.delete(keep);
  };
}

/** Отказ проверки сейчас уведёт со страницы: открытая форма откладывает набранное до следующего открытия. */
export const keepForms = () => {
  for (const keep of open) keep();
};
