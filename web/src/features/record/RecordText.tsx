// Текст записи для чтения — один для всех видов, обычный Markdown без рамок (страница, «Проверка», чужой кристалл,
// версия). У отклонения два своих поля: «Что не так» и «Решили» стоят обычными заголовками, пустое не показано.
import { useTranslation } from "react-i18next";
import { type LangString, pickText } from "../../ui/lang";
import { ownDescription, type TextField, textOf } from "../../ui/textOf";
import type { selectionRange } from "../chat/context";
import { Body, type WikiTarget } from "./Body";
import { wikiTarget } from "./ref";

/** Выделение в тексте записи; field — текст, показанный своим полем: место в нём и есть место в поле. */
type OnTextSelection = (
  range: ReturnType<typeof selectionRange>,
  ambiguous: string,
  field?: TextField,
) => void;

const FIELDS = [
  ["body", "teamwork.deviation.failed"],
  ["description", "teamwork.deviation.decided"],
] as const;

/** Текст под своим названием — так, как если бы заголовок стоял в самом тексте. */
export function NamedText({
  name,
  text,
  was,
  target = wikiTarget,
  onSelection,
}: {
  name: string;
  text: string;
  was?: string;
  target?: (to: string) => WikiTarget;
  onSelection?: OnTextSelection;
}) {
  return (
    <>
      <h2>{name}</h2>
      <Body text={text} was={was} target={target} onSelection={onSelection} />
    </>
  );
}

export function RecordText({
  payload,
  base,
  target = wikiTarget,
  onSelection,
}: {
  payload: unknown;
  /** Версия, с которой текст сравнен. */
  base?: unknown;
  target?: (to: string) => WikiTarget;
  onSelection?: OnTextSelection;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const whole = textOf(payload, lang);
  const before = base === undefined ? undefined : textOf(base, lang);
  if (!whole && !before) return null;
  if (!ownDescription(payload) || (base !== undefined && !ownDescription(base)))
    return <Body text={whole} was={before} target={target} onSelection={onSelection} />;
  const field = (from: unknown, name: TextField) =>
    pickText((from as { [field in TextField]?: LangString })[name], lang);
  return (
    <div className="prose">
      {FIELDS.map(([name, word]) => {
        const text = field(payload, name);
        const was = base === undefined ? undefined : field(base, name);
        return (
          (text.trim() || was?.trim()) && (
            <NamedText
              key={name}
              name={t(word)}
              text={text}
              was={was}
              target={target}
              onSelection={onSelection && ((range, ambiguous) => onSelection(range, ambiguous, name))}
            />
          )
        );
      })}
    </div>
  );
}
