import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useContext, useEffect, useId, useRef, useState } from "react";
import { ComboBox, ComboBoxStateContext, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { FirstLine, twins } from "../../ui/FirstLine";
import { unitLabel } from "../../ui/format";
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

function TagsField({
  f,
  value,
  onChange,
}: {
  f: FormField;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const { t } = useTranslation();
  const { lang } = useText();
  const [text, setText] = useState("");
  const query = useDebounced(text.trim().replace(/^#/, "").toLowerCase());
  // подсказки — теги, которые уже стоят на записях, с частотой; новый тег — просто Enter
  const known = useQuery({ ...q.tags(query), enabled: query.length > 0 });
  const choose = (tag: string) => {
    if (tag && !value.includes(tag)) onChange([...value, tag]);
    setText("");
  };
  // the typed tag goes into the draft at once (Ctrl+Enter may save in the same keystroke), in the list's spelling when
  // the list has answered; save() then gives every tag the spelling the pool has (poolSpelling)
  const add = (raw: string) => {
    const typed = raw.trim().replace(/^#/, "");
    choose(knownSpelling(known.data ?? [], typed) ?? typed.toLowerCase());
  };
  const options = (known.data ?? [])
    .filter((x) => !value.includes(x.tag) && x.tag.toLocaleLowerCase() !== query)
    .map((x) => ({ id: x.tag, label: `#${x.tag}`, meta: String(x.count) }));
  const sug = useSuggest(query ? options : [], text ? 0 : null, (o) => choose(o.id));
  // a tag typed in full (case aside) is the one Enter adds, even when a longer one is highlighted, unless the arrows
  // chose another one
  const typedNow = text.trim().replace(/^#/, "");
  const whole =
    typedNow && query === typedNow.toLowerCase() ? knownSpelling(known.data ?? [], typedNow) : undefined;
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && whole && !sug.moved) {
      e.preventDefault();
      choose(whole);
      return;
    }
    if (sug.onKey(e)) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add(text);
    } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
  };
  return (
    <span className="refs">
      {value.map((v) => (
        <span key={v} className="pill">
          #{v}
          <button
            type="button"
            aria-label={t("edit.remove", { what: v })}
            onClick={() => onChange(value.filter((x) => x !== v))}
          >
            <Icon name="cross" size={12} />
          </button>
        </span>
      ))}
      <span className="suggest__wrap">
        <input
          className="fld fld--inline"
          role="combobox"
          aria-expanded={sug.open}
          aria-label={pickText(f.label, lang)}
          value={text}
          placeholder={t(f.key === "codes" ? "edit.add_code" : "edit.add_tag")}
          onChange={(e) => {
            setText(e.target.value);
            sug.reopen();
          }}
          onKeyDown={onKey}
          onBlur={() => add(text)}
          {...sug.fieldProps}
        />
        {sug.list}
      </span>
    </span>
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

/** Свойства в правке (разд. 5.4): строки «значок типа · имя · значение» по форме шаблона; «+ Свойство» — своё. */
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

export function PropertyEditor({
  template,
  draft,
  labels,
  issues,
  onChange,
  crystal,
  holder,
  shut,
}: {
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
}) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const set = (key: string, v: FieldValue, l?: Record<string, string>) =>
    onChange({ ...draft, values: { ...draft.values, [key]: v } }, l);
  const rels = useQuery({ ...q.vocab("rel", crystal), enabled: Object.keys(draft.links ?? {}).length > 0 });
  const links = linkFields(template, draft, rels.data);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const held = (keys: string[]) => keys.map((key) => holder?.(key)).find(Boolean) ?? null;
  const waits = (keys: string[]) => shut || !!held(keys) || undefined;
  return (
    <fieldset className="props props--edit">
      <legend className="sr-only">{t("record.props")}</legend>
      <div className="prop prop--gist" data-field="summary_plain">
        <span className="k">
          <Icon name="text" size={14} />
          <span>{t("record.p_summary")}</span>
        </span>
        <span className="v" inert={waits(["summary_plain"])}>
          <textarea
            className="fld fld--gist"
            aria-label={t("record.p_summary")}
            placeholder={t("edit.summary_ph")}
            rows={1}
            value={draft.summary}
            // суть — одна фраза: Enter не переносит строку (Ctrl+Enter по-прежнему записывает)
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) e.preventDefault();
            }}
            onChange={(e) => onChange({ ...draft, summary: e.target.value.replace(/\n+/g, " ") })}
          />
        </span>
        <HeldBy person={held(["summary_plain"])} />
      </div>
      {template?.form.map((f) => {
        const v = draft.values[f.key];
        const err = issues[f.key];
        const empty = v == null || v === "" || (Array.isArray(v) && !v.length);
        const keys = storedKeys(f);
        return (
          <div key={f.key} className="prop" data-field={keys[0]} data-invalid={err ? true : undefined}>
            <span className="k">
              <Icon name={ICON[f.type]} size={14} />
              <span>{capital(pickText(f.label, lang), lang)}</span>
            </span>
            <span className="v" inert={waits(keys)}>
              {f.type === "object" || f.type === "record" ? (
                <RefField
                  f={f}
                  value={(v as string[]) ?? []}
                  labels={labels}
                  onChange={(x, l) => set(f.key, x, l)}
                />
              ) : f.type === "quantity" ? (
                <QuantityField f={f} value={(v as Quantity) ?? {}} onChange={(x) => set(f.key, x)} />
              ) : f.type === "tags" ? (
                <TagsField f={f} value={(v as string[]) ?? []} onChange={(x) => set(f.key, x)} />
              ) : f.type === "choice" ? (
                <ChoiceField f={f} value={(v as string) ?? ""} onChange={(x) => set(f.key, x)} />
              ) : f.type === "date" ? (
                <input
                  type="date"
                  className="fld"
                  aria-label={pickText(f.label, lang)}
                  value={(v as string) ?? ""}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              ) : f.type === "period" ? (
                <span className="qty">
                  <input
                    type="date"
                    className="fld"
                    aria-label={t("edit.from")}
                    value={(v as { from?: string })?.from ?? ""}
                    onChange={(e) => set(f.key, { ...((v as object) ?? {}), from: e.target.value })}
                  />
                  —
                  <input
                    type="date"
                    className="fld"
                    aria-label={t("edit.to")}
                    value={(v as { to?: string })?.to ?? ""}
                    onChange={(e) => set(f.key, { ...((v as object) ?? {}), to: e.target.value })}
                  />
                </span>
              ) : (
                <input
                  className="fld"
                  aria-label={pickText(f.label, lang)}
                  value={(v as string) ?? ""}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              )}
              {f.required && empty && !err && <span className="need">{t("card.need")}</span>}
              {err && (
                <span className="fielderr" role="alert">
                  {err}
                </span>
              )}
            </span>
            <HeldBy person={held(keys)} />
          </div>
        );
      })}
      {links.map((f) => {
        const rel = f.path;
        const v = draft.links?.[rel] ?? [];
        return (
          <div key={f.key} className="prop">
            <span className="k">
              <Icon name="link" size={14} />
              <span>{capital(pickText(f.label, lang), lang)}</span>
            </span>
            <span className="v">
              <RefField
                f={f}
                value={v}
                labels={labels}
                crystal={crystal}
                onChange={(x, l) => onChange({ ...draft, links: { ...draft.links, [rel]: x } }, l)}
              />
              {f.required && !v.length && <span className="need">{t("card.need")}</span>}
            </span>
          </div>
        );
      })}
      {draft.extra.map((x, i) => (
        <div key={JSON.stringify(x.was ?? x.property)} className="prop" data-field="qualifiers">
          <span className="k">
            <Icon name="dash" size={14} />
            <span>{x.label}</span>
          </span>
          <span className="v" inert={waits(["qualifiers"])}>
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
          </span>
          <HeldBy person={held(["qualifiers"])} />
        </div>
      ))}
      {adding ? (
        <div className="prop">
          <span className="k">
            <Icon name="plus" size={14} />
          </span>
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
                const label = newName.trim();
                const property = label
                  .toLowerCase()
                  .replace(/[^\p{L}\p{N}]+/gu, "_")
                  .replace(/^_|_$/g, "");
                onChange({ ...draft, extra: [...draft.extra, { property, label, value: "" }] });
                setNewName("");
                setAdding(false);
              } else if (e.key === "Escape") setAdding(false);
            }}
            onBlur={() => !newName && setAdding(false)}
          />
        </div>
      ) : (
        <button
          type="button"
          className="addprop"
          disabled={waits(["qualifiers"])}
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" size={14} />
          {t("edit.add_prop")}
        </button>
      )}
    </fieldset>
  );
}
