// Текст записи для чтения — один для всех видов, обычный Markdown без рамок (страница, «Проверка», чужой кристалл,
// версия). У отклонения два своих поля: «Что не так» и «Решили» стоят обычными заголовками, пустое не показано.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { type LangString, pickText } from "../../ui/lang";
import { ownDescription, type TextField, textOf, textPieces, wholePieces } from "../../ui/textOf";
import type { selectionRange } from "../chat/context";
import { textAttributes } from "../text/textStyle";
import { Body, type WikiTarget } from "./Body";
import type { PicturePlace } from "./Pictures";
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

/** Запись в кеше под адресом страницы (он бывает по ключу), вид — из показанного текста, даже у черновика.
 * Чужой записи и версии местный шаблон не подходит. Описания видов читает страница тому, кто пишет; ради вида текста
 * никто ничего не запрашивает. */
function useTextStyle(payload: unknown, place?: PicturePlace) {
  const client = useQueryClient();
  const { ref } = useParams({ strict: false });
  const record = place?.own ? client.getQueryData(q.record(ref ?? place.id).queryKey) : undefined;
  const templates = useQuery({ ...q.templates("atom", record?.crystal?.id), enabled: false });
  const kind = (payload as { kind?: string } | null)?.kind;
  return record ? templates.data?.find((x) => x.code === kind)?.style : undefined;
}

/** Текст под своим названием — так, как если бы заголовок стоял в самом тексте. */
export function NamedText({
  name,
  text,
  firstLine,
  was,
  target = wikiTarget,
  onSelection,
  pictures,
}: {
  name: string;
  text: string;
  firstLine?: number;
  was?: string;
  target?: (to: string) => WikiTarget;
  onSelection?: OnTextSelection;
  pictures?: PicturePlace;
}) {
  return (
    <>
      <h2>{name}</h2>
      <Body
        text={text}
        was={was}
        firstLine={firstLine}
        target={target}
        onSelection={onSelection}
        pictures={pictures}
      />
    </>
  );
}

/** Номер первой видимой строки в исходнике: при чтении может быть пропущено повторное название.
 * Несколько разных полей в одном тексте — у такого места нет однозначного номера строки. */
function firstLineOf(payload: unknown, lang: string) {
  const pieces = wholePieces(payload, lang);
  const [piece] = pieces;
  if (!piece || pieces.length !== 1) return;
  const skip = textPieces(payload, lang)[0]?.skip ?? 0;
  if (!skip) return 1;
  // skip считает символы Unicode, а перевод строки в CodeMirror всегда один.
  const before = Array.from(piece.text).slice(0, skip).join("");
  return before.split(/\r\n?|\n/).length;
}

export function RecordText({
  payload,
  base,
  target = wikiTarget,
  onSelection,
  pictures,
}: {
  payload: unknown;
  /** Версия, с которой текст сравнен. */
  base?: unknown;
  target?: (to: string) => WikiTarget;
  onSelection?: OnTextSelection;
  pictures?: PicturePlace;
}) {
  const { t, i18n } = useTranslation();
  const textStyle = useTextStyle(payload, pictures);
  const lang = i18n.language;
  const whole = textOf(payload, lang);
  const before = base === undefined ? undefined : textOf(base, lang);
  if (!whole && !before) return null;
  if (!ownDescription(payload) || (base !== undefined && !ownDescription(base)))
    return (
      <Body
        text={whole}
        was={before}
        firstLine={pictures?.own ? firstLineOf(payload, lang) : undefined}
        textStyle={textStyle}
        target={target}
        onSelection={onSelection}
        pictures={pictures}
      />
    );
  const field = (from: unknown, name: TextField) =>
    pickText((from as { [field in TextField]?: LangString })[name], lang);
  return (
    <div className="prose" {...textAttributes(textStyle)}>
      {FIELDS.map(([name, word]) => {
        const text = field(payload, name);
        const was = base === undefined ? undefined : field(base, name);
        return (
          (text.trim() || was?.trim()) && (
            <NamedText
              key={name}
              name={t(word)}
              text={text}
              firstLine={name === "body" ? 1 : undefined}
              was={was}
              target={target}
              onSelection={onSelection && ((range, ambiguous) => onSelection(range, ambiguous, name))}
              pictures={pictures}
            />
          )
        );
      })}
    </div>
  );
}
