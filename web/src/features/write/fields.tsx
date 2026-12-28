import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  type ComponentProps,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ComboBox, ComboBoxStateContext, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { DayField } from "../../ui/DayField";
import { FirstLine, twins } from "../../ui/FirstLine";
import { unitLabel } from "../../ui/format";
import { Icon, type IconName } from "../../ui/icons";
import { type LangString, langOf, pickText, useText } from "../../ui/lang";
import type { RoomPerson } from "../live/collab";
import { HeldBy } from "../live/HeldBy";
import {
  type Asked,
  type Draft,
  type FieldValue,
  type FormField,
  propertyCode,
  type Quantity,
  type Template,
} from "./proposal";
import { useDebounced, useSuggest } from "./Suggest";
import { storedKeys } from "./sharedFields";
import { knownSpelling } from "./tagPool";
import "../record/record.css";
import "./i18n/load";
import "./write.css";
import { Select } from "../../ui/Select";

const ICON: Record<FormField["type"], IconName> = {
  object: "link",
  record: "link",
  quantity: "ruler",
  date: "calendar",
  period: "calendar",
  choice: "stack",
  tags: "tag",
  text: "dash",
};

/** A pick closes the list. Nothing stays selected in the field, so React Aria would keep the list open under the
 *  pointer, and the next Tab would take the option the pointer happens to lie on. */
function CloseOnPick({ picked }: { picked: number }) {
  const state = useContext(ComboBoxStateContext);
  const seen = useRef(picked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only one more chip closes the list
  useEffect(() => {
    if (picked > seen.current) state?.close();
    seen.current = picked;
  }, [picked]);
  return null;
}

/** What a field of records offers for one that is not there yet (asked.ts). */
export interface Asking {
  /** Those begun from this field and not written yet. */
  waits: Asked[];
  /** The kinds the crystal of the record takes; without it any. */
  kinds?: string[];
  /** Opens a new record with this name beside; without it this person writes nothing there. kinds: those the field and
   * the crystal take, none: any. */
  begin?: (name: string, kinds: string[]) => void;
  open: (a: Asked) => void;
  drop: (a: Asked) => void;
}

/** The last row of the list: a new record. */
const NEW_ROW = "new";

/** The search of a field of records. Tab takes the lit row, and the pointer may just lie on it: a new record is begun
 * only by a press or Enter. */
function RefInput(p: ComponentProps<typeof Input>) {
  const rows = useContext(ComboBoxStateContext)?.selectionManager;
  return (
    <Input
      {...p}
      className="fld fld--inline"
      onKeyDownCapture={(e) => {
        if (e.key === "Tab" && rows?.focusedKey === NEW_ROW) rows.setFocusedKey(null);
      }}
      onKeyDown={(e) => {
        // React Aria closes the list; the editor handles Escape only when it was already closed.
        if (e.key === "Escape" && e.currentTarget.getAttribute("aria-expanded") === "true") {
          e.stopPropagation();
        }
      }}
    />
  );
}

/** A record in a field. One picked before the page was left has no name here when it opens again: it is asked for. */
function RefChip({ of, label, onDrop }: { of: string; label?: string; onDrop: () => void }) {
  const { t } = useTranslation();
  const { text } = useText();
  const record = useQuery({ ...q.record(of), enabled: !label && /^(atm|ent):/.test(of) });
  const name = label || text((record.data?.payload as { label?: LangString } | undefined)?.label) || of;
  return (
    <span className="pill" data-tip="">
      <span className="pill__t" data-name>
        {name}
      </span>
      <button type="button" aria-label={t("edit.remove", { what: name })} onClick={onDrop}>
        <Icon name="cross" size={12} />
      </button>
    </span>
  );
}

/** Ссылки на записи: плашки с крестиком и поле с подсказками (React Aria ComboBox). Записи с набранным названием ещё
 * нет — последняя строка начинает её, а поле держит её название, пока она не записана. */
export function RefField({
  f,
  value,
  labels,
  onChange,
  crystal,
  asking,
}: {
  f: FormField;
  value: string[];
  labels: Record<string, string>;
  onChange: (v: string[], labels: Record<string, string>) => void;
  /** Records of the accepted kinds come from the record's crystal; «О чём» searches everywhere. */
  crystal?: string | null;
  asking?: Asking;
}) {
  const { t } = useTranslation();
  const { lang } = useText();
  const [text, setText] = useState("");
  const query = useDebounced(text);
  // правило поля kinds (прежде entity_classes) сужает выбор
  const kinds = f.accepts?.kinds?.length ? f.accepts.kinds : (f.accepts?.entity_classes ?? []);
  // the service filters by one kind and by crystal; several kinds take a longer list, filtered here
  const typed = f.type === "record" && kinds.length > 0;
  const hits = useQuery(
    typed
      ? q.pick("atom", query, kinds.length > 1 ? 50 : 8, kinds.length === 1 ? kinds[0] : undefined, crystal)
      : q.pick("atom", query),
  );
  const items = (hits.data?.items ?? []).filter(
    (h) => !value.includes(h.ref) && (!kinds.length || !h.kind || kinds.includes(h.kind)),
  );
  const same = twins(items.map((h) => h.label ?? h.ref));
  const choices = items.map((h) => {
    const label = h.label ?? h.ref;
    return { ref: h.ref, label, line: same.has(label) };
  });
  const name = text.trim();
  // of the kinds of the field a cloud crystal may take only some, or none: then nothing is begun from it
  const fit = kinds.filter((k) => !asking?.kinds || asking.kinds.includes(k));
  const begin = fit.length || !kinds.length ? asking?.begin : undefined;
  if (name && begin) choices.push({ ref: NEW_ROW, label: t("asked.new", { name }), line: false });
  const waits = asking?.waits ?? [];

  return (
    <span className="refs" data-about={f.path === "about" || undefined}>
      {value.map((r) => (
        <RefChip
          key={r}
          of={r}
          label={labels[r]}
          onDrop={() =>
            onChange(
              value.filter((x) => x !== r),
              labels,
            )
          }
        />
      ))}
      {waits.map((a) => (
        <span key={a.key} className="pill pill--waits" data-tip={t("asked.waits", { name: a.label })}>
          <button
            type="button"
            className="pill__t pill__go"
            aria-label={t("asked.waits", { name: a.label })}
            onClick={() => asking?.open(a)}
          >
            {a.label}
          </button>
          <button
            type="button"
            aria-label={t("edit.remove", { what: a.label })}
            onClick={() => asking?.drop(a)}
          >
            <Icon name="cross" size={12} />
          </button>
        </span>
      ))}
      {/* The input holds a search query. Only choosing a record adds its ref to the chips. */}
      <ComboBox
        aria-label={pickText(f.label, lang)}
        inputValue={text}
        onInputChange={setText}
        items={choices}
        selectedKey={null}
        menuTrigger="focus"
        allowsCustomValue
        // an empty list stays open only for a typed query: after a pick it closes and leaves the page to a reader
        allowsEmptyCollection={!!name}
        onSelectionChange={(k) => {
          if (k === NEW_ROW) {
            setText("");
            begin?.(name, fit);
            return;
          }
          const h = items.find((x) => x.ref === k);
          if (!h) return;
          onChange([...value, h.ref], { ...labels, [h.ref]: h.label ?? h.ref });
          setText("");
        }}
        className="refs__box"
      >
        <CloseOnPick picked={value.length + waits.length} />
        <RefInput placeholder={t("edit.add_record")} />
        <Popover className="palette" placement="bottom start">
          <ListBox className="palette__list">
            {(h: (typeof choices)[number]) => (
              <ListBoxItem id={h.ref} textValue={h.label} className="palette__opt">
                <span className="palette__label" data-lines="2">
                  {h.label}
                </span>
                {h.line && <FirstLine recordRef={h.ref} />}
              </ListBoxItem>
            )}
          </ListBox>
        </Popover>
      </ComboBox>
    </span>
  );
}

/** A quantity as its field shows it, and what is typed there as a quantity. */
const quantityText = (v: Quantity) =>
  v.amount != null ? String(v.amount).replace(".", ",") : (v.value_text ?? "");
const quantityOf = (raw: string): Quantity => {
  const n = Number(raw.replace("−", "-").replace(",", ".").trim());
  if (raw.trim() === "") return { amount: null, value_text: null };
  return Number.isFinite(n) ? { amount: n, value_text: null } : { amount: null, value_text: raw.trim() };
};

const UNITS = ["%", "Cel", "K", "hPa", "kPa", "Pa", "s", "min", "h", "V", "A", "W", "m", "mm", "m/s", "1"];

function QuantityField({
  f,
  value,
  onChange,
}: {
  f: FormField;
  value: Quantity;
  onChange: (v: Quantity) => void;
}) {
  const { t, i18n } = useTranslation();
  const props = useQuery(q.vocab("property"));
  const prop = props.data?.find((p) => p.code === (value.property ?? f.property));
  const unit = value.unit ?? f.unit ?? (prop as { unit?: string } | undefined)?.unit ?? "";
  const id = useId();
  const [raw, setRaw] = useState(quantityText(value));
  // another value came from outside (a shared text): what was typed («1,») stays while it says the same
  const shown = quantityText(value);
  if (raw !== shown && quantityText(quantityOf(raw)) !== shown) setRaw(shown);
  return (
    <span className="qty">
      {!f.property && (
        <Select
          label={t("edit.quantity")}
          value={value.property ?? ""}
          onChange={(v) => onChange({ ...value, property: v || null })}
        >
          <option value="">{t("edit.quantity")}</option>
          {props.data?.map((p) => (
            <option key={p.code} value={p.code}>
              {pickText(p.label, i18n.language)}
            </option>
          ))}
        </Select>
      )}
      <input
        id={id}
        className="fld num"
        inputMode="decimal"
        aria-label={pickText(f.label, i18n.language)}
        value={raw}
        placeholder="___"
        onChange={(e) => {
          const v = e.target.value;
          setRaw(v);
          onChange({ ...value, ...quantityOf(v), ...(v.trim() === "" ? {} : { unit }) });
        }}
      />
      <Select
        className="unit"
        label={t("edit.unit")}
        value={unit}
        onChange={(v) => onChange({ ...value, unit: v })}
      >
        {[...new Set([unit, ...UNITS].filter(Boolean))].map((u) => (
          <option key={u} value={u}>
            {unitLabel(u, i18n.language) || u}
          </option>
        ))}
      </Select>
    </span>
  );
}

/** The tags of a record: chips and one field. While one types, the first row of the list is lit: the same word, then
 * the tags that begin so, then those that hold it, last the new one. Enter and leaving the field take the lit row; after
 * Esc has shut the list, the word as it was typed. */
function TagsField({
  f,
  name,
  value,
  onChange,
}: {
  f: FormField;
  name?: string;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const { t } = useTranslation();
  const { lang } = useText();
  const [text, setText] = useState("");
  const typed = text.trim().replace(/^#/, "");
  const low = typed.toLowerCase();
  const query = useDebounced(low);
  const known = useQuery({ ...q.tags(query), enabled: query.length > 0, placeholderData: keepPreviousData });
  const pool = low ? (known.data ?? []) : [];
  const same = knownSpelling(pool, typed);
  const at = (tag: string) => tag.toLowerCase().indexOf(low);
  const rows = pool
    .filter((x) => !value.includes(x.tag) && at(x.tag) >= 0)
    .sort(
      (x, y) =>
        Number(y.tag === same) - Number(x.tag === same) || Number(at(x.tag) > 0) - Number(at(y.tag) > 0),
    )
    .map((x) => ({ id: x.tag, label: `#${x.tag}`, meta: String(x.count) }));
  const asked = query === low && !known.isPlaceholderData && !!known.data;
  if (low && asked && !same && !value.includes(low))
    rows.push({ id: low, label: t("edit.new_tag", { tag: `#${low}` }), meta: "" });
  const choose = (tag: string) => {
    if (tag && !value.includes(tag)) onChange([...value, tag]);
    setText("");
  };
  // the typed tag goes into the draft at once (Ctrl+Enter may save in the same keystroke), in the list's spelling when
  // the list has answered; save() then gives every tag the spelling the pool has (poolSpelling)
  const add = () => choose(knownSpelling(pool, typed) ?? low);
  const sug = useSuggest(rows, low ? 0 : null, (o) => choose(o.id));
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (sug.onKey(e)) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
  };
  return (
    <Chips value={value} sign="#" onChange={onChange}>
      <span className="suggest__wrap">
        <input
          className="fld fld--inline"
          role="combobox"
          aria-expanded={sug.open}
          aria-label={name ?? pickText(f.label, lang)}
          value={text}
          placeholder={value.length ? undefined : t("edit.add")}
          onChange={(e) => {
            setText(e.target.value);
            sug.reopen();
          }}
          onKeyDown={onKey}
          onBlur={() => (sug.lit ? choose(sug.lit.id) : add())}
          {...sug.fieldProps}
        />
        {sug.list}
      </span>
    </Chips>
  );
}

function Chips({
  value,
  sign = "",
  onChange,
  children,
}: {
  value: string[];
  sign?: string;
  onChange: (v: string[]) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <span className="refs">
      {value.map((v) => (
        <span key={v} className="pill">
          {sign}
          {v}
          <button
            type="button"
            aria-label={t("edit.remove", { what: v })}
            onClick={() => onChange(value.filter((x) => x !== v))}
          >
            <Icon name="cross" size={12} />
          </button>
        </span>
      ))}
      {children}
    </span>
  );
}

/** Other names and codes: chips and one field, a comma or Enter ends a name. They are typed as they are. */
function WordsField({
  f,
  name,
  value,
  onChange,
}: {
  f: FormField;
  name?: string;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const { t } = useTranslation();
  const { lang } = useText();
  const [text, setText] = useState("");
  const add = () => {
    const word = text.trim();
    if (word && !value.includes(word)) onChange([...value, word]);
    setText("");
  };
  return (
    <Chips value={value} onChange={onChange}>
      <input
        className="fld fld--inline"
        aria-label={name ?? pickText(f.label, lang)}
        value={text}
        placeholder={value.length ? undefined : t("edit.by_comma")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={add}
      />
    </Chips>
  );
}

function ChoiceField({ f, value, onChange }: { f: FormField; value: string; onChange: (v: string) => void }) {
  const { i18n } = useTranslation();
  const vocab = useQuery({ ...q.vocab(f.scheme ?? "kind"), enabled: !!f.scheme });
  return (
    <Select label={pickText(f.label, i18n.language)} value={value} onChange={(v) => onChange(v)}>
      <option value="" />
      {vocab.data?.map((v) => (
        <option key={v.code} value={v.code}>
          {pickText(v.label, i18n.language)}
        </option>
      ))}
    </Select>
  );
}

/** The control of one field of a form. name: the word it has on the page, where the form gives it another or none. */
export function FieldControl({
  f,
  name,
  value,
  labels,
  onChange,
  crystal,
  asking,
}: {
  f: FormField;
  name?: string;
  value: FieldValue;
  labels: Record<string, string>;
  onChange: (v: FieldValue, labels?: Record<string, string>) => void;
  crystal?: string | null;
  asking?: Asking;
}) {
  const { t, i18n } = useTranslation();
  const word = name ?? pickText(f.label, i18n.language);
  if (f.type === "object" || f.type === "record")
    return (
      <RefField
        f={f}
        value={(value as string[]) ?? []}
        labels={labels}
        onChange={onChange}
        crystal={crystal}
        asking={asking}
      />
    );
  if (f.type === "quantity")
    return <QuantityField f={f} value={(value as Quantity) ?? {}} onChange={onChange} />;
  if (f.type === "tags") {
    const Field = f.path === "tags" ? TagsField : WordsField;
    return <Field f={f} name={name} value={(value as string[]) ?? []} onChange={onChange} />;
  }
  if (f.type === "choice") return <ChoiceField f={f} value={(value as string) ?? ""} onChange={onChange} />;
  if (f.type === "date")
    return (
      <DayField label={word} hint={t("edit.from_day")} value={(value as string) ?? ""} onChange={onChange} />
    );
  if (f.type === "period") {
    const { from, to } = (value ?? {}) as { from?: string; to?: string };
    return (
      <span className="qty">
        <DayField
          label={t("edit.from")}
          hint={t("edit.from_day")}
          value={from ?? ""}
          onChange={(v) => onChange({ from: v, to })}
        />
        —
        <DayField
          label={t("edit.to")}
          hint={t("edit.to_day")}
          value={to ?? ""}
          onChange={(v) => onChange({ from, to: v })}
        />
      </span>
    );
  }
  return (
    <input
      className="fld"
      aria-label={word}
      value={(value as string) ?? ""}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** One picker for each link the kind requires or recommends, and for a preset link (`answers` from «Ответить»):
 * named with the word of the link. */
export function linkFields(
  template: Template | undefined,
  draft: Draft,
  rels: { code: string; label: { ru?: string; en?: string } }[] | undefined,
): FormField[] {
  const named = new Map((template?.links ?? []).map((l) => [l.rel, l]));
  const given = Object.entries(draft.links ?? {}).flatMap(([rel, refs]) => (refs.length ? [rel] : []));
  const begun = (draft.asked ?? []).flatMap(({ at }) => (at.startsWith("links.") ? [at.slice(6)] : []));
  const preset = [...new Set([...given, ...begun])].filter((rel) => !named.has(rel));
  return [
    ...[...named.values()].map((l) => ({
      key: `link:${l.rel}`,
      path: l.rel,
      type: "record" as const,
      label: l.label,
      required: l.required,
      accepts: { kinds: l.to_kinds, rel: l.rel },
    })),
    ...preset.map((rel) => ({
      key: `link:${rel}`,
      path: rel,
      type: "record" as const,
      label: rels?.find((r) => r.code === rel)?.label ?? { en: rel },
      accepts: { rel },
    })),
  ];
}

/** A field name with a capital first letter: the vocabularies write link names small («отвечает на»). */
function capital(text: string, lang: string) {
  return text.charAt(0).toLocaleUpperCase(lang) + text.slice(1);
}

export interface FieldsOf {
  template: Template | undefined;
  draft: Draft;
  labels: Record<string, string>;
  issues: Record<string, string>;
  onChange: (d: Draft, labels?: Record<string, string>) => void;
  /** The crystal of the record: the words of its links, and the records a field takes. */
  crystal?: string | null;
  /** What a field (Asked.at) offers for a record that is not there yet; without it nothing: a form that is only shown. */
  asking?: (at: string) => Asking;
  /** A shared text: the other person who is in a field of the record now; shut — no connection, every field waits. */
  holder?: (key: string) => RoomPerson | null;
  shut?: boolean;
}

/** page: the rows «word – field» of a stored record, in the grid of the page it is read on (record/Facts.tsx). */
export const RowLook = createContext<"form" | "page">("form");

/** A row of the form: its word and its field. keys: the fields of the record it writes into. */
export function FieldRow({
  p,
  name,
  icon,
  keys = [],
  error,
  need,
  children,
}: {
  p: Pick<FieldsOf, "holder" | "shut">;
  name: ReactNode;
  icon: IconName;
  keys?: string[];
  error?: string;
  /** The kind asks for it, and it stands empty. */
  need?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const page = useContext(RowLook) === "page";
  const held = keys.map((key) => p.holder?.(key)).find(Boolean) ?? null;
  const waits = (keys.length > 0 && p.shut) || !!held || undefined;
  const marks = { "data-field": keys[0], "data-invalid": error ? true : undefined };
  const field = (
    <>
      {children}
      {need && !error && <span className="need">{t("card.need")}</span>}
      {error && (
        <span className="fielderr" role="alert">
          {error}
        </span>
      )}
    </>
  );
  if (page)
    return (
      <div className="facts__row" {...marks}>
        <dt>
          {typeof name === "string" ? <span>{name}</span> : name}
          <HeldBy person={held} />
        </dt>
        <dd inert={waits}>{field}</dd>
      </div>
    );
  return (
    <div className="prop" {...marks}>
      <span className="k">
        <Icon name={icon} size={14} />
        <span>{name}</span>
      </span>
      <span className="v" inert={waits}>
        {field}
      </span>
      <HeldBy person={held} />
    </div>
  );
}

/** The short text beside the body: one sentence, so Enter begins no line (Ctrl+Enter still ends the writing). */
export function Gist({ p, className = "" }: { p: Pick<FieldsOf, "draft" | "onChange">; className?: string }) {
  const { t } = useTranslation();
  return (
    <textarea
      className={`fld fld--gist ${className}`.trim()}
      aria-label={t("record.p_summary")}
      placeholder={t("edit.summary_ph")}
      rows={1}
      value={p.draft.summary}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) e.preventDefault();
      }}
      onChange={(e) => p.onChange({ ...p.draft, summary: e.target.value.replace(/\n+/g, " ") })}
    />
  );
}

/** One field of the form in its row. */
export function FormRow({ p, f, name }: { p: FieldsOf; f: FormField; name?: string }) {
  const { i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const { draft, onChange } = p;
  const v = draft.values[f.key];
  const asking = p.asking?.(`values.${f.key}`);
  const empty = (v == null || v === "" || (Array.isArray(v) && !v.length)) && !asking?.waits.length;
  return (
    <FieldRow
      p={p}
      name={name ?? capital(pickText(f.label, lang), lang)}
      icon={ICON[f.type]}
      keys={storedKeys(f)}
      error={p.issues[f.key]}
      need={!!f.required && empty}
    >
      <FieldControl
        f={f}
        name={name}
        value={v}
        labels={p.labels}
        onChange={(x, l) => onChange({ ...draft, values: { ...draft.values, [f.key]: x } }, l)}
        crystal={p.crystal}
        asking={asking}
      />
    </FieldRow>
  );
}

type Own = Draft["extra"][number];

/** The links the kind asks for, the properties of one's own, and the way to add one. */
export function OwnRows({ p }: { p: FieldsOf }) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const { template, draft, labels, crystal, onChange } = p;
  const linked = Object.keys(draft.links ?? {}).length > 0 || !!draft.asked?.length;
  const rels = useQuery({ ...q.vocab("rel", crystal), enabled: linked });
  const links = linkFields(template, draft, rels.data);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const page = useContext(RowLook) === "page";
  const add = () => {
    const label = newName.trim();
    const property = propertyCode(label, draft.extra, template);
    onChange({ ...draft, extra: [...draft.extra, { property, label, value: "" }] });
    setNewName("");
    setAdding(false);
  };
  // the properties the kind has besides its form stand below the others, filled or not
  const given = template?.added ?? [];
  const asks = (x: Own) => given.some((y) => y.property === x.property);
  const own: Own[] = [
    ...draft.extra.filter((x) => !asks(x)),
    ...given.flatMap(({ property, label }) => {
      const there = draft.extra.filter((x) => x.property === property);
      return there.length ? there : [{ property, label: pickText(label, lang) || property, value: "" }];
    }),
  ];
  const put = (x: Own, value: string) => {
    const { extra, removed = [] } = draft;
    // one of the kind that nobody has filled is not in the record yet
    if (!extra.includes(x)) return onChange({ ...draft, extra: [...extra, { ...x, value }] });
    if (value || x.was || !asks(x))
      return onChange({ ...draft, extra: extra.map((y) => (y === x ? { ...y, value } : y)) });
    // emptied, it is out again; a stored value of it goes too
    const gone = removed.includes(x.property) ? removed : [...removed, x.property];
    onChange({ ...draft, extra: extra.filter((y) => y !== x), removed: gone });
  };
  const rows = (
    <>
      {links.map((f) => {
        const rel = f.path;
        const v = draft.links?.[rel] ?? [];
        const asking = p.asking?.(`links.${rel}`);
        return (
          <FieldRow
            key={f.key}
            p={{}}
            name={capital(pickText(f.label, lang), lang)}
            icon="link"
            need={!!f.required && !v.length && !asking?.waits.length}
          >
            <RefField
              f={f}
              value={v}
              labels={labels}
              crystal={crystal}
              asking={asking}
              onChange={(x, l) => onChange({ ...draft, links: { ...draft.links, [rel]: x } }, l)}
            />
          </FieldRow>
        );
      })}
      {own.map((x) => (
        <FieldRow
          key={JSON.stringify(x.was ?? x.property)}
          p={p}
          name={x.label}
          icon="dash"
          keys={["qualifiers"]}
        >
          <input
            className="fld"
            aria-label={x.label}
            value={x.value}
            onChange={(e) => put(x, e.target.value)}
          />
          {draft.extra.includes(x) && (
            <button
              type="button"
              className="iconbtn"
              aria-label={t("edit.remove", { what: x.label })}
              onClick={() =>
                onChange({
                  ...draft,
                  extra: draft.extra.filter((y) => y !== x),
                  removed: [...(draft.removed ?? []), x.property],
                })
              }
            >
              <Icon name="cross" size={12} />
            </button>
          )}
        </FieldRow>
      ))}
      {adding && (
        <FieldRow p={{}} name="" icon="plus">
          <input
            className="fld"
            // biome-ignore lint/a11y/noAutofocus: поле появилось по нажатию «+ Свойство» — фокус ожидаем
            autoFocus
            aria-label={t("edit.prop_name")}
            placeholder={t("edit.prop_name")}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newName.trim()) {
                e.preventDefault();
                add();
              } else if (e.key === "Escape") {
                e.preventDefault(); // the field only: the text goes on
                setAdding(false);
              }
            }}
            onBlur={() => !newName && setAdding(false)}
          />
        </FieldRow>
      )}
    </>
  );
  return (
    <>
      {page ? <dl className="facts facts--edit">{rows}</dl> : rows}
      {!adding && (
        <button
          type="button"
          className="addprop"
          disabled={p.shut || !!p.holder?.("qualifiers") || undefined}
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" size={14} />
          {t("edit.add_prop")}
        </button>
      )}
    </>
  );
}

/** Свойства новой записи (разд. 5.4): строки «значок типа · имя · значение» по форме шаблона; «+ Свойство» — своё. */
export function PropertyEditor(p: FieldsOf) {
  const { t } = useTranslation();
  return (
    <fieldset className="props props--edit">
      <legend className="sr-only">{t("record.props")}</legend>
      <FieldRow p={p} name={t("record.p_summary")} icon="text" keys={["summary_plain"]}>
        <Gist p={p} />
      </FieldRow>
      {p.template?.form.map((f) => (
        <FormRow key={f.key} p={p} f={f} />
      ))}
      <OwnRows p={p} />
    </fieldset>
  );
}
