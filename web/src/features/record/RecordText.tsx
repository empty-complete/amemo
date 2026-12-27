// Текст записи для чтения — один для всех видов, обычный Markdown без рамок (страница, «Проверка», чужой кристалл,
// версия). У отклонения два своих поля: «Не прошло» и «Решили» стоят обычными заголовками, пустое не показано.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { type LangString, pickText } from "../../ui/lang";
import { ownDescription, type TextField, textOf } from "../../ui/textOf";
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
  target = wikiTarget,
  onSelection,
  pictures,
}: {
  name: string;
  text: string;
  target?: (to: string) => WikiTarget;
  onSelection?: OnTextSelection;
  pictures?: PicturePlace;
}) {
  return (
    <>
      <h2>{name}</h2>
      <Body text={text} target={target} onSelection={onSelection} pictures={pictures} />
    </>
  );
}

export function RecordText({
  payload,
  target = wikiTarget,
  onSelection,
  pictures,
}: {
  payload: unknown;
  target?: (to: string) => WikiTarget;
  onSelection?: OnTextSelection;
  pictures?: PicturePlace;
}) {
  const { t, i18n } = useTranslation();
  const textStyle = useTextStyle(payload, pictures);
  const lang = i18n.language;
  const whole = textOf(payload, lang);
  if (!whole) return null;
  if (!ownDescription(payload))
    return (
      <Body
        text={whole}
        textStyle={textStyle}
        target={target}
        onSelection={onSelection}
        pictures={pictures}
      />
    );
  const p = payload as { [field in TextField]?: LangString };
  return (
    <div className="prose" {...textAttributes(textStyle)}>
      {FIELDS.map(([field, name]) => {
        const text = pickText(p[field], lang);
        return (
          text.trim() && (
            <NamedText
              key={field}
              name={t(name)}
              text={text}
              target={target}
              onSelection={onSelection && ((range, ambiguous) => onSelection(range, ambiguous, field))}
              pictures={pictures}
            />
          )
        );
      })}
    </div>
  );
}
