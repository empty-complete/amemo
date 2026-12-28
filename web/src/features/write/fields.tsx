import { Button } from "@heroui/react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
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
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { dayOf, typedDay } from "../../ui/day";
import { FirstLine, twins } from "../../ui/FirstLine";
import { unitLabel } from "../../ui/format";
import { InfoTip } from "../../ui/InfoTip";
import { Icon, type IconName } from "../../ui/icons";
import { langOf, pickText, typedString, useText } from "../../ui/lang";
import type { RoomPerson } from "../live/collab";
import { HeldBy } from "../live/HeldBy";
import { KindPicker } from "./KindPicker";
import type { Draft, FieldValue, FormField, Quantity, Template } from "./proposal";
import { SameNameHint } from "./SameNameHint";
import { useDebounced, useSuggest } from "./Suggest";
import { storedKeys } from "./sharedFields";
import { knownSpelling } from "./tagPool";
import "../record/record.css";
import "./write.css";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";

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

/** Ссылки на объекты или записи: плашки с крестиком и поле с подсказками (React Aria ComboBox). */
export function RefField({
  f,
  value,
  labels,
  onChange,
  crystal,
}: {
  f: FormField;
  value: string[];
  labels: Record<string, string>;
  onChange: (v: string[], labels: Record<string, string>) => void;
  /** A typed link: records of the accepted kinds from the record's crystal; «О чём» and objects search everywhere. */
  crystal?: string | null;
}) {
  const { t } = useTranslation();
  const { lang } = useText();
  const [text, setText] = useState("");
  const query = useDebounced(text);
  const named = f.type === "object";
  const session = useQuery({ ...q.session(), enabled: named });
  const input = useRef<HTMLInputElement>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [restoreFocus, setRestoreFocus] = useState(false);
  useEffect(() => {
    if (!restoreFocus) return;
    input.current?.focus({ preventScroll: true });
    setRestoreFocus(false);
  }, [restoreFocus]);
  // объект — атом любого вида: поиск по всем записям, правило поля kinds (прежде entity_classes) сужает выбор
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
  if (named && session.data?.can_write && session.data.agent.startsWith("person:"))
    choices.push({ ref: "create", label: t("edit.create_object"), line: false });

  function closeCreate() {
    setNewName(null);
    // The option that opened the dialog unmounts with the popover.
    setRestoreFocus(true);
  }

  return (
    <span className="refs">
      {value.map((r) => (
        <span key={r} className={`pill ${f.type === "object" ? "obj" : ""}`} data-tip="">
          <span className="pill__t" data-name>
            {labels[r] ?? r}
          </span>
          <button
            type="button"
            aria-label={t("edit.remove", { what: labels[r] ?? r })}
            onClick={() =>
              onChange(
                value.filter((x) => x !== r),
                labels,
              )
            }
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
        menuTrigger={restoreFocus ? "input" : "focus"}
        allowsCustomValue
        // an empty list stays open only for a typed query: after a pick it closes and leaves the page to a reader
        allowsEmptyCollection={!!text.trim()}
        onSelectionChange={(k) => {
          if (k === "create") {
            setNewName(text.trim());
            return;
          }
          const h = items.find((x) => x.ref === k);
          if (!h) return;
          onChange([...value, h.ref], { ...labels, [h.ref]: h.label ?? h.ref });
          setText("");
        }}
        className="refs__box"
      >
        <CloseOnPick picked={value.length} />
        <Input
          ref={input}
          onKeyDown={(e) => {
            // React Aria closes the list; the editor handles Escape only when it was already closed.
            if (e.key === "Escape" && e.currentTarget.getAttribute("aria-expanded") === "true") {
              e.stopPropagation();
            }
          }}
          className="fld fld--inline"
          placeholder={f.type === "object" ? t("edit.add_object") : t("edit.add_record")}
        />
        <Popover className="palette" placement="bottom start">
          <ListBox className="palette__list">
            {(h: (typeof choices)[number]) => (
              <ListBoxItem id={h.ref} textValue={h.label} className="palette__opt">
                <span className="palette__label">{h.label}</span>
                {h.line && <FirstLine recordRef={h.ref} />}
              </ListBoxItem>
            )}
          </ListBox>
        </Popover>
      </ComboBox>
      {newName !== null && (
        <NewObject
          initialName={newName}
          kinds={kinds}
          onClose={closeCreate}
          onCreated={(ref, label) => {
            onChange(value.includes(ref) ? value : [...value, ref], { ...labels, [ref]: label });
            setText("");
            closeCreate();
          }}
        />
      )}
    </span>
  );
}

/** Новый объект прямо из поля: атом предустановленного вида с одной подписью. Виды — из правила поля kinds, без
 * правила — виды семьи object; выбор — общий KindPicker. Пишет только человек с правом записи: basis не задан.
 * Запись с тем же названием уже есть в любом кристалле — она под названием, нажатие берёт её вместо новой. */
function NewObject({
  initialName,
  kinds,
  onCreated,
  onClose,
}: {
  initialName: string;
  kinds: string[];
  onCreated: (ref: string, label: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { lang } = useText();
  const client = useQueryClient();
  const [name, setName] = useState(initialName);
  const [kind, setKind] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const label = name.trim();
  const valid = !!label && !!kind;

  async function create() {
    if (!valid || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      // без основания basis пишет только человек: проверить действующего автора, обновив сессию
      const session = await client.fetchQuery({ ...q.session(), staleTime: 0 });
      if (!session.can_write || !session.agent.startsWith("person:")) {
        setError(t("edit.object_no_access"));
        return;
      }
      const payload = { kind, label: typedString(label, lang) };
      const result = data(
        await api.POST("/submit", { body: { proposals: [{ target: "atom", payload: payload as never }] } }),
      );
      const ref = (result.records[0] as { ref?: string } | undefined)?.ref;
      if (!ref?.startsWith("atm:")) {
        setError(t("edit.object_unconfirmed"));
        return;
      }
      for (const key of ["pick", "records", "search", "graph", "changes", "base", "folders"]) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      onCreated(ref, label);
    } catch (e) {
      setError(errorText(e, t("edit.object_unconfirmed")));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <Window title={t("edit.create_object")} busy={saving} onOpenChange={(open) => !open && onClose()}>
      <p>{t("edit.object_help")}</p>
      <label className="object-field">
        {t("edit.object_name")}
        <input className="fld" value={name} onChange={(e) => setName(e.target.value)} disabled={saving} />
      </label>
      <SameNameHint kind={kind} label={name} onPick={(ref, said) => !busy.current && onCreated(ref, said)} />
      <fieldset className="object-field" disabled={saving}>
        <legend>{t("edit.object_class")}</legend>
        <KindPicker
          inline
          value={kind}
          placeholder={t("edit.object_choose_class")}
          kinds={kinds.length ? kinds : undefined}
          family={kinds.length ? undefined : "object"}
          onChange={(x) => setKind(x.code)}
        />
      </fieldset>
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
      <WindowFoot>
        <Button variant="ghost" isDisabled={saving} onPress={onClose}>
          {t("folders.cancel")}
        </Button>
        <Button className="pillbtn" isDisabled={!valid} isPending={saving} onPress={create}>
          {t("edit.object_attach")}
        </Button>
      </WindowFoot>
    </Window>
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
}: {
  f: FormField;
  name?: string;
  value: FieldValue;
  labels: Record<string, string>;
  onChange: (v: FieldValue, labels?: Record<string, string>) => void;
}) {
  const { t, i18n } = useTranslation();
  const word = name ?? pickText(f.label, i18n.language);
  if (f.type === "object" || f.type === "record")
    return <RefField f={f} value={(value as string[]) ?? []} labels={labels} onChange={onChange} />;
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

/** A day, typed in the order of the language. An empty one says what it is for. What is no day stays as it was typed,
 * with a mark: the service does not take it, and nothing else goes in its place. */
function DayField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const id = useId();
  // null: nobody types here now
  const [typed, setTyped] = useState<string | null>(null);
  const wrong = (typed === null && !!value && dayOf(value, lang) !== value) || undefined;
  return (
    <span className="dayfld" data-invalid={wrong}>
      <input
        className="fld"
        inputMode="numeric"
        aria-label={label}
        aria-invalid={wrong}
        aria-describedby={wrong && id}
        placeholder={typed === null ? hint : t("edit.day_form")}
        value={typed ?? typedDay(value, lang)}
        onFocus={() => setTyped(typedDay(value, lang))}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(dayOf(e.target.value, lang) ?? e.target.value.trim());
        }}
        onBlur={() => setTyped(null)}
      />
      {wrong && (
        <InfoTip id={id} tone="warning">
          {t("edit.day_wrong")}
        </InfoTip>
      )}
    </span>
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
  const preset = Object.entries(draft.links ?? {})
    .filter(([rel, refs]) => refs.length && !named.has(rel))
    .map(([rel]) => rel);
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
  /** The crystal of the record: the words of its links. */
  crystal?: string | null;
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
  const empty = v == null || v === "" || (Array.isArray(v) && !v.length);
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
      />
    </FieldRow>
  );
}

/** The links the kind asks for, the properties of one's own, and the way to add one. */
export function OwnRows({ p }: { p: FieldsOf }) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const { template, draft, labels, crystal, onChange } = p;
  const rels = useQuery({ ...q.vocab("rel", crystal), enabled: Object.keys(draft.links ?? {}).length > 0 });
  const links = linkFields(template, draft, rels.data);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const page = useContext(RowLook) === "page";
  const add = () => {
    const label = newName.trim();
    const property = label
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "_")
      .replace(/^_|_$/g, "");
    onChange({ ...draft, extra: [...draft.extra, { property, label, value: "" }] });
    setNewName("");
    setAdding(false);
  };
  const rows = (
    <>
      {links.map((f) => {
        const rel = f.path;
        const v = draft.links?.[rel] ?? [];
        return (
          <FieldRow
            key={f.key}
            p={{}}
            name={capital(pickText(f.label, lang), lang)}
            icon="link"
            need={!!f.required && !v.length}
          >
            <RefField
              f={f}
              value={v}
              labels={labels}
              crystal={crystal}
              onChange={(x, l) => onChange({ ...draft, links: { ...draft.links, [rel]: x } }, l)}
            />
          </FieldRow>
        );
      })}
      {draft.extra.map((x, i) => (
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
            onChange={(e) =>
              onChange({
                ...draft,
                extra: draft.extra.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)),
              })
            }
          />
          <button
            type="button"
            className="iconbtn"
            aria-label={t("edit.remove", { what: x.label })}
            onClick={() =>
              onChange({
                ...draft,
                extra: draft.extra.filter((_, j) => j !== i),
                removed: [...(draft.removed ?? []), x.property],
              })
            }
          >
            <Icon name="cross" size={12} />
          </button>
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
