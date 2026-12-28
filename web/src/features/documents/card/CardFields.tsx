// The bibliography of a document in writing: each field in the place where it is read (CardRows.tsx), the empty ones, the
// type, the Latin form and the label under «Все поля». What is typed lies in the draft of the record as the whole block
// (Draft.card) and goes out with its text. A value nobody touched goes back as it came: a number stays a number, a date
// keeps its parts. The title is the title of the page, the origin of each field is written by the service.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../../api/queries";
import type { IconName } from "../../../ui/icons";
import { Select } from "../../../ui/Select";
import { same } from "../../live/fields";
import { ownService } from "../../record/rights";
import type { Writing } from "../../record/Ties";
import { afterTurn } from "../../record/turn";
import type { TypedCard } from "../../write/card";
import { FieldRow } from "../../write/fields";
import {
  DATES,
  dateText,
  fieldKey,
  fieldsOf,
  latinFields,
  NAMES,
  type Name,
  names,
  parseField,
  plainText,
  SELDOM,
  setField,
  typeOf,
  WIRE,
  withType,
} from "./bib";
import { cleanNames, Names } from "./Names";
import { useTypes } from "./query";
import "../i18n/load";
import "./card.css";

/** The text of a field as its place shows it. */
const textOf = (field: string, value: unknown) => (DATES.has(field) ? dateText(value) : plainText(value));
/** A value one line cannot hold (an object of a field amemo does not know): shown, never rewritten. */
const fixed = (field: string, value: unknown) =>
  !DATES.has(field) && !NAMES.has(field) && !!value && typeof value === "object" && !Array.isArray(value);
const filled = (field: string, value: unknown) =>
  NAMES.has(field) ? names(value).length > 0 : textOf(field, value) !== "";
const LONG = new Set(["abstract", "note"]);
/** The bibliography as the writing began: stored — of the record, card — with what was typed over it before. */
export interface Began {
  stored: TypedCard;
  card: TypedCard;
}

interface FieldProps {
  field: string;
  /** What it is called on the page. */
  name: string;
  id: string;
  value: unknown;
  began: unknown;
  onChange: (value: unknown) => void;
}

function TextLine({ field, name, id, value, began, onChange }: FieldProps) {
  const shown = textOf(field, value);
  const [raw, setRaw] = useState(shown);
  // a space at the end is typed, not stored; another value came from outside (a joined text)
  if (raw !== shown && textOf(field, parseField(field, raw, began)) !== shown) setRaw(shown);
  const type = (text: string) => {
    setRaw(text);
    onChange(text === textOf(field, began) ? began : parseField(field, text, began));
  };
  if (LONG.has(field))
    return (
      <textarea
        id={id}
        className="fld"
        aria-label={name}
        rows={3}
        value={raw}
        onChange={(e) => type(e.target.value)}
      />
    );
  return (
    <input
      id={id}
      className="fld"
      aria-label={name}
      value={raw}
      spellCheck={field === "citation-key" ? false : undefined}
      inputMode={DATES.has(field) ? "numeric" : undefined}
      placeholder={DATES.has(field) ? "2020-05-12" : undefined}
      onChange={(e) => type(e.target.value)}
    />
  );
}

function NameLines({ name, value, onChange }: FieldProps) {
  const [list, setList] = useState<Name[]>(() => names(value));
  // an empty row is only on the screen
  if (!same(cleanNames(list), cleanNames(names(value)))) setList(names(value));
  return (
    <Names
      label={name}
      list={list}
      onChange={(next) => {
        setList(next);
        onChange(cleanNames(next));
      }}
    />
  );
}

function Field(props: FieldProps) {
  const { field, value } = props;
  if (NAMES.has(field)) return <NameLines {...props} />;
  if (fixed(field, value)) return <output className="muted">{plainText(value)}</output>;
  return <TextLine {...props} />;
}

const ICONS: Record<string, IconName> = { issued: "calendar", accessed: "calendar", submitted: "calendar" };

export default function CardFields({
  typed,
  began,
  place,
  cloud,
  focus,
}: {
  typed: Writing;
  began: Began;
  /** here: those filled when the writing began, in the places of reading; all: the rest, under «Все поля». */
  place: "here" | "all";
  /** A card of a cloud crystal: a field that never leaves this computer is not offered. */
  cloud: boolean;
  /** The field the person came to fill: the cursor stands in it. */
  focus?: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("en") ? "en" : "ru";
  const { draft, change } = typed;
  const session = useQuery(q.session());
  const own = ownService(session.data);
  const types = useTypes(own);
  const known = types.data ?? [];
  const { stored } = began;
  const now = draft.card ?? stored;
  const waits = session.isPending || (own && types.isPending);
  useEffect(() => {
    const at = waits || !focus ? null : document.getElementById(`card-field-${focus}`);
    const root = at?.closest<HTMLElement>(".editor");
    if (at && root) return afterTurn(root, () => at.focus());
  }, [waits, focus]);
  if (waits) return null;
  const code = typeOf(now.bib, known);
  const set = (next: TypedCard) => {
    // back to what the record says: nothing of the bibliography was typed
    const { card: _typed, ...rest } = draft;
    const plain = same(next.bib, stored.bib) && same(next.en, stored.en);
    change(plain ? rest : { ...draft, card: next });
  };
  const word = (field: string) =>
    field === "citation-key"
      ? t("docs.card.label")
      : t(`docs.field.${fieldKey(field, code)}`, { defaultValue: field });
  const { first, more } = fieldsOf({ ...began.card.bib, ...now.bib }, code, known);
  const read = (field: string) => !SELDOM.has(field) && filled(field, began.card.bib[field]);
  const fields = [...first, ...more, "citation-key"].filter(
    (field) => field !== "title" && (!cloud || WIRE.has(field)) && read(field) === (place === "here"),
  );
  const latin = place === "all" ? latinFields(now.bib, { ...began.card.en, ...now.en }) : [];
  const row = (block: keyof TypedCard, field: string) => {
    const key = block === "en" ? `en-${field}` : field;
    const name = block === "en" ? t("docs.card.latin", { field: word(field) }) : word(field);
    return (
      <FieldRow key={key} p={{}} name={name} icon={ICONS[field] ?? "text"}>
        <Field
          field={field}
          name={name}
          id={`card-field-${key}`}
          value={now[block][field]}
          began={stored[block][field]}
          onChange={(value) => set({ ...now, [block]: setField(now[block], field, value) })}
        />
      </FieldRow>
    );
  };
  const usual = typeOf(began.card.bib, known) === "document";
  const choice = known.length > 0 && usual === (place === "all") && (
    <FieldRow p={{}} name={t("docs.card.type")} icon="file">
      <Select
        label={t("docs.card.type")}
        value={code}
        onChange={(next) => set({ ...now, bib: withType(now.bib, next, known) })}
      >
        {known.map((x) => (
          <option key={x.code} value={x.code}>
            {t(`docs.types.${x.code}`, { defaultValue: x.name[lang] })}
          </option>
        ))}
        {/* another type, as it came from a file of references, the net or Zotero: last, under its name */}
        {!known.some((x) => x.code === code) && <option value={code}>{code}</option>}
      </Select>
    </FieldRow>
  );
  return (
    <>
      {choice}
      {fields.map((field) => row("bib", field))}
      {latin.map((field) => row("en", field))}
    </>
  );
}
