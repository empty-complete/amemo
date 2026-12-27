// The form of a document card (literature, lit-18; design 5.2–5.3): «Тип» with the seventeen types, the fields of the
// type at once, «Ещё поля» for the rest, the language always, «Метка» under them. Read as a list of values; «Править»
// turns the values into fields. Only the fields the person changed leave the form: an untouched value goes back as it
// came (a number stays a number, a date keeps its parts), and the service writes their origin (bib_by) and the title.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Fold } from "../../../ui/Fold";
import { Select } from "../../../ui/Select";
import {
  type Bib,
  type CardType,
  DATES,
  dateText,
  fieldKey,
  fieldsOf,
  languageName,
  NAMES,
  type Name,
  names,
  parseField,
  plainText,
  setField,
  typeOf,
  WIRE,
  withType,
} from "./bib";
import { cleanNames, Names, NamesView } from "./Names";
import "../i18n/load";

/** The text of a field as the form shows it. */
function textOf(field: string, value: unknown): string {
  return DATES.has(field) ? dateText(value) : plainText(value);
}

/** A value the form cannot edit as one line (an object of a field it does not know): shown, never rewritten. */
const fixed = (field: string, value: unknown) =>
  !DATES.has(field) &&
  !NAMES.has(field) &&
  value != null &&
  typeof value === "object" &&
  !Array.isArray(value);

export function CardForm({
  bib,
  types,
  editing,
  busy,
  cloud = false,
  onSave,
  onCancel,
}: {
  bib: Bib;
  types: CardType[];
  editing: boolean;
  busy?: boolean;
  /** A card of a cloud crystal: a field that never leaves this computer is not offered (design 10.3). */
  cloud?: boolean;
  onSave?: (bib: Bib) => void;
  onCancel?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("en") ? "en" : "ru";
  // only the person's own choice of type: a type accepted meanwhile shows at once and is not turned back
  const [chosen, setCode] = useState<string | null>(null);
  const code = chosen ?? typeOf(bib, types);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<Record<string, Name[]>>({});
  const [more, setMore] = useState(false);
  const { first, more: rest } = fieldsOf(bib, code, types);
  const name = (field: string) => t(`docs.field.${fieldKey(field, code)}`, { defaultValue: field });
  const known = types.some((x) => x.code === code);

  /** The body to save: the chosen type and only the fields the person touched. */
  const result = (): Bib => {
    let next = chosen === null || chosen === typeOf(bib, types) ? { ...bib } : withType(bib, chosen, types);
    for (const [field, text] of Object.entries(texts))
      if (text !== textOf(field, bib[field]))
        next = setField(next, field, parseField(field, text, bib[field]));
    for (const [field, list] of Object.entries(people)) next = setField(next, field, cleanNames(list));
    return next;
  };

  const row = (field: string) => {
    const value = bib[field];
    if (!editing) {
      const text = field === "language" ? languageName(value, i18n.language) : textOf(field, value);
      const shown = NAMES.has(field) ? names(value).length > 0 : text !== "";
      if (!shown) return null;
      return (
        <div className="card-form__row" key={field} data-field={field}>
          <dt>{name(field)}</dt>
          <dd>{NAMES.has(field) ? <NamesView list={names(value)} /> : text}</dd>
        </div>
      );
    }
    if (cloud && !WIRE.has(field)) return null;
    if (NAMES.has(field))
      return (
        <div className="card-form__row" key={field} data-field={field}>
          <Names
            label={name(field)}
            list={people[field] ?? names(value)}
            onChange={(list) => setPeople({ ...people, [field]: list })}
          />
        </div>
      );
    const id = `card-field-${field}`;
    const long = field === "abstract" || field === "note";
    return (
      <div className="card-form__row" key={field} data-field={field}>
        <label htmlFor={id}>{name(field)}</label>
        {fixed(field, value) ? (
          <output id={id} className="muted">
            {plainText(value)}
          </output>
        ) : long ? (
          <textarea
            id={id}
            className="fld"
            rows={3}
            value={texts[field] ?? textOf(field, value)}
            onChange={(e) => setTexts({ ...texts, [field]: e.target.value })}
          />
        ) : (
          <input
            id={id}
            className="fld"
            value={texts[field] ?? textOf(field, value)}
            inputMode={DATES.has(field) ? "numeric" : undefined}
            placeholder={DATES.has(field) ? "2020-05-12" : undefined}
            onChange={(e) => setTexts({ ...texts, [field]: e.target.value })}
          />
        )}
      </div>
    );
  };

  const shownMore = rest.filter((f) => row(f) !== null);
  const label = plainText(bib["citation-key"]);
  return (
    <form
      className="card-form"
      aria-busy={busy || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        onSave?.(result());
      }}
    >
      <div className="card-form__row card-form__type" data-field="type">
        {editing ? (
          <>
            <span aria-hidden="true">{t("docs.card.type")}</span>
            <Select label={t("docs.card.type")} value={code} onChange={setCode}>
              {types.map((x) => (
                <option key={x.code} value={x.code}>
                  {t(`docs.types.${x.code}`, { defaultValue: x.name[lang] })}
                </option>
              ))}
              {/* another CSL type, as it came from a file of references, the net or Zotero: last, under its name */}
              {!known && <option value={code}>{code}</option>}
            </Select>
          </>
        ) : (
          <dl>
            <dt>{t("docs.card.type")}</dt>
            <dd>{known ? t(`docs.types.${code}`) : code}</dd>
          </dl>
        )}
      </div>
      {editing ? first.map(row) : <dl className="card-form__list">{first.map(row)}</dl>}
      {shownMore.length > 0 && (
        <Fold
          summary={t("docs.card.do.fields")}
          open={more}
          onOpenChange={setMore}
          className="card-form__more"
        >
          {/* the rest is drawn only while open: a closed fold holds no fields */}
          {more && (editing ? shownMore.map(row) : <dl className="card-form__list">{shownMore.map(row)}</dl>)}
        </Fold>
      )}
      {editing
        ? !cloud && (
            <div className="card-form__row card-form__label" data-field="citation-key">
              <label htmlFor="card-field-citation-key">{t("docs.card.label")}</label>
              <input
                id="card-field-citation-key"
                className="fld"
                spellCheck={false}
                value={texts["citation-key"] ?? label}
                onChange={(e) => setTexts({ ...texts, "citation-key": e.target.value })}
              />
            </div>
          )
        : label && (
            <p className="card-form__label muted" data-field="citation-key">
              {t("docs.card.label")}: <code>{label}</code>
            </p>
          )}
      {editing && (
        <div className="card-form__do">
          <Button size="sm" type="submit" isDisabled={busy}>
            {t("docs.card.do.save")}
          </Button>
          <Button size="sm" variant="ghost" onPress={onCancel} isDisabled={busy}>
            {t("docs.card.do.cancel")}
          </Button>
        </div>
      )}
    </form>
  );
}
