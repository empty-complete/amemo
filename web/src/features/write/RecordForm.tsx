// The text and the fields of a record in writing (FINAL 8): each in the place where it is read (RecordBody,
// Facts). What stands empty opens under «Все поля», in the same order; a field that was filled when the writing began
// stays in its place also when it is emptied, so nothing moves under the hand.
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Unfold } from "../../ui/Fold";
import { formatValue } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { leadOf } from "../../ui/textOf";
import { HeldBy } from "../live/HeldBy";
import { conditionOf, type Value } from "../record/Facts";
import { QUOTED, Quote, sourceName } from "../record/Sources";
import { useDocumentNames } from "../source/documentNames";
import { FieldRow, type FieldsOf, FormRow, Gist, OwnRows } from "./fields";
import {
  type Draft,
  type DraftSource,
  type FieldIssues,
  type FieldValue,
  type FormField,
  fieldsOf,
  isEmpty,
  ownGist,
  type Quantity,
  VALUED,
} from "./proposal";
import { SourceIssue, WhichDocument } from "./SourcesEditor";
import { typedValue, withCondition, wordsOfCondition } from "./valueText";

type SourceView = components["schemas"]["SourceView"];

/** The rows under the text, in the order one reads them, and their words. */
const ROWS = [
  ["valid_from", "page.valid"],
  ["aliases", "page.names"],
  ["codes", "page.code"],
  ["tags", "page.tags"],
] as const;

const isValue = (f: FormField) => f.path.startsWith("content.values");
const blank = (f: FormField, v: FieldValue) => {
  if (f.type !== "period") return isEmpty(f, v);
  const { from, to } = (v ?? {}) as { from?: string; to?: string };
  return !from && !to;
};

/** The short text stands over the body in reading: not when the text or the title says it already, nor when it only
 * repeated the title of a kept draft that was renamed since. */
const leads = (d: Draft) => {
  const said = (text: string) => ({ ru: text });
  return !!leadOf({ label: said(d.label), summary_plain: said(ownGist(d)), body: said(d.body) }, "ru");
};

const waitsFor = (p: FieldsOf, key: string) => p.shut || !!p.holder?.(key) || undefined;

function MainValue({ p, f }: { p: FieldsOf; f: FormField }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { draft, onChange } = p;
  const value = (draft.values[f.key] ?? {}) as Quantity;
  const words = formatValue(value, lang);
  // what is typed is compared with the value of the beginning: a unit wiped out on the way comes back with the number
  const began = useRef(value);
  const [raw, setRaw] = useState(words);
  if (raw !== words && formatValue(typedValue(raw, began.current, lang), lang) !== words) {
    began.current = value; // set by another person of a shared text
    setRaw(words);
  }
  const set = (v: Quantity) => onChange({ ...draft, values: { ...draft.values, [f.key]: v } });
  const typed = wordsOfCondition(value);
  const condition = conditionOf(value as Value, lang);
  const error = p.issues[f.key];
  return (
    <>
      <p
        className="rec__value"
        data-field="content"
        data-invalid={error ? true : undefined}
        inert={waitsFor(p, "content")}
      >
        <input
          aria-label={t("page.value")}
          placeholder={t("page.value")}
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            const next = typedValue(e.target.value, began.current, lang);
            const { qualifiers } = value as { qualifiers?: unknown };
            set({ ...next, ...(qualifiers ? { qualifiers } : {}) } as Quantity);
          }}
        />
        {typed ? (
          <input
            className="rec__condition"
            aria-label={t("page.condition")}
            value={typed.value_text ?? ""}
            onChange={(e) => set(withCondition(value, e.target.value))}
          />
        ) : (
          condition && <span className="rec__condition">{condition}</span>
        )}
      </p>
      <HeldBy person={p.holder?.("content") ?? null} />
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function SourceField({
  source,
  view,
  issue,
  onOpen,
  onChange,
}: {
  source: DraftSource;
  view: SourceView;
  issue?: string;
  onOpen?: (source: SourceView) => void;
  /** null: it is taken away. None: the source is only read. */
  onChange?: (next: DraftSource | null) => void;
}) {
  const { t } = useTranslation();
  const file = { ...source, object_name: source.object_name || view.object_name };
  const title = useDocumentNames([file])(file);
  const seen = view.object_name ? view : { ...view, object_name: title };
  const name = sourceName({ ...view, object_name: title }, t);
  return (
    <>
      <span className="srcfld">
        <button type="button" className="fld srcfld__go" onClick={() => onOpen?.(seen)}>
          <span>{name}</span>
          <Icon name="chev" size={14} />
        </button>
        {onChange && (
          <button
            type="button"
            className="iconbtn srcfld__off"
            aria-label={t("edit.remove", { what: name })}
            data-tip={t("edit.remove", { what: name })}
            onClick={() => onChange(null)}
          >
            <Icon name="cross" size={12} />
          </button>
        )}
      </span>
      {onChange && <WhichDocument source={source} onChange={onChange} />}
      {onChange && issue && <SourceIssue text={issue} onTake={(quote) => onChange({ ...source, quote })} />}
    </>
  );
}

/** What a record has on its page besides its own fields. */
export interface Parts {
  /** The values of a thing: each is a record of its own. */
  values?: ReactNode;
  /** The ones no record says yet, under «Все поля». */
  blanks?: ReactNode;
  links?: ReactNode;
  /** The bibliography of a document: the fields read under the text, and the rest under «Все поля», which stands open
   * when one of them was asked for. read — as it is read: a shared text does not hold it. */
  card?: { here: ReactNode; all: ReactNode; read: ReactNode; open: boolean };
}

export function RecordForm({
  issues,
  body,
  kind,
  fresh,
  attachments,
  lost,
  parts = {},
  wide,
  onWide,
  sourceView = (source) => source as unknown as SourceView,
  onSource,
  onAddSource,
  ...form
}: Omit<FieldsOf, "issues"> & {
  issues: FieldIssues | null;
  /** The text itself. */
  body: ReactNode;
  /** The choice of the kind. */
  kind: ReactNode;
  /** A new record shows the fields of its template in Tab order, after the body. */
  fresh?: boolean;
  /** New files keep the choice of a document, its actions and the whole quote. */
  attachments?: ReactNode;
  /** The person may not write there any more: the text is typed on, the rows under it are only read. */
  lost?: boolean;
  parts?: Parts;
  /** «Все поля» as the person left it; null: not pressed yet. A look at «Исходник» does not shut it. */
  wide: boolean | null;
  onWide: (open: boolean) => void;
  /** A typed source with what the page knows of its file; onSource opens it beside the text. */
  sourceView?: (source: DraftSource) => SourceView;
  onSource?: (source: SourceView) => void;
  onAddSource: () => void;
}) {
  const { t } = useTranslation();
  const p: FieldsOf = { ...form, issues: issues?.fields ?? {} };
  const rowsOf: FieldsOf = lost ? { ...p, shut: true } : p;
  const { template, draft, onChange } = p;
  const all = fieldsOf(template);
  const id = useId();
  const [began] = useState(() => ({
    lead: leads(draft),
    summary: !!draft.summary.trim(),
    sources: draft.sources.length > 0,
    // by the place in the record: another kind may have another key for it
    filled: new Set(all.filter((f) => !blank(f, draft.values[f.key])).map((f) => f.path)),
    // a field waits for its record: one who comes back to the text sees it
    waits: !!draft.asked?.length,
  }));
  const filled = (f: FormField) => began.filled.has(f.path);
  const main = !fresh && VALUED.has(draft.kind) ? all.find((f) => isValue(f) && filled(f)) : undefined;
  const given = fresh ? (template?.form ?? []) : [];
  const rows = [
    ...all.filter((f) => isValue(f) && f !== main).map((f) => ({ f, name: undefined })),
    ...ROWS.flatMap(([path, word]) => all.filter((f) => f.path === path).map((f) => ({ f, name: t(word) }))),
  ];
  const known = new Set([main, ...given, ...rows.map((r) => r.f)]);
  const rest = all.filter((f) => !known.has(f));
  const field = (f: FormField) => <FormRow key={f.key} p={p} f={f} />;
  const extra = rows.filter(({ f }) => !given.includes(f));
  const here = [...given.map((f) => ({ f, name: undefined })), ...extra.filter(({ f }) => filled(f))];
  const empty = extra.filter(({ f }) => !filled(f));
  const amiss =
    [...empty.map((r) => r.f), ...rest].some((f) => p.issues[f.key]) ||
    (!draft.sources.length && Object.keys(issues?.sources ?? {}).length > 0);
  const open = !lost && (wide ?? (amiss || began.waits || !!draft.facts?.length || !!parts.card?.open));
  const quoted = QUOTED.has(draft.kind);
  const setSources = (sources: DraftSource[]) => onChange({ ...draft, sources });
  const sourceWord = t("edit.add_source");
  const addSource = !lost && (
    <button
      type="button"
      className="iconbtn facts__menu"
      aria-label={t("edit.add_source_full")}
      data-tip={t("edit.add_source_full")}
      onClick={onAddSource}
    >
      <Icon name="plus" size={14} />
    </button>
  );
  const showSummary = fresh && (began.summary || (lost && !!draft.summary.trim()));
  const summary = (
    <FieldRow p={rowsOf} name={t("record.p_summary")} keys={["summary_plain"]}>
      <Gist p={rowsOf} />
    </FieldRow>
  );
  const kindRow = (
    <FieldRow p={{}} name={t("record.p_kind")}>
      {kind}
    </FieldRow>
  );
  return (
    <>
      {main && <MainValue p={p} f={main} />}
      {!fresh && began.lead && (
        <div className="rec__lead" data-field="summary_plain" inert={waitsFor(p, "summary_plain")}>
          <Gist p={p} className="fld--text" />
          <HeldBy person={p.holder?.("summary_plain") ?? null} />
        </div>
      )}
      {body}
      {attachments}
      {!fresh && draft.sources.length > 0 && (
        <div className="rec__sources">
          {draft.sources.map((s, i) => (
            <div key={`${s.object || s.identifier}-${JSON.stringify(s.selectors)}`} className="rec__source">
              {quoted && s.quote && <Quote text={s.quote} />}
              <dl className="facts facts--edit facts--source">
                <FieldRow
                  p={p}
                  name={
                    <>
                      <span className={i ? "sr-only" : undefined}>{sourceWord}</span>
                      {!i && addSource}
                    </>
                  }
                  keys={["sources"]}
                >
                  <SourceField
                    source={s}
                    issue={issues?.sources[i]}
                    view={sourceView(s)}
                    onOpen={onSource}
                    onChange={
                      lost
                        ? undefined
                        : (next) =>
                            setSources(
                              draft.sources.flatMap((x, j) => (j === i ? (next ? [next] : []) : [x])),
                            )
                    }
                  />
                </FieldRow>
              </dl>
            </div>
          ))}
        </div>
      )}
      {parts.values}
      {parts.card && (
        <dl className="facts facts--edit" inert={lost || undefined}>
          {parts.card.here}
        </dl>
      )}
      {(fresh || here.length > 0) && (
        <dl className="facts facts--edit">
          {fresh && !lost && kindRow}
          {showSummary && summary}
          {here.map(({ f, name }) => (
            <FormRow key={f.key} p={rowsOf} f={f} name={name} />
          ))}
        </dl>
      )}
      {fresh && <OwnRows p={rowsOf} addable={open} />}
      <Unfold open={open} id={id}>
        <dl className="facts facts--edit facts--all">
          {!fresh && kindRow}
          {rest.filter((f) => f.path === "about").map(field)}
          {parts.blanks}
          {parts.card?.all}
          {empty.map(({ f, name }) => (
            <FormRow key={f.key} p={p} f={f} name={name} />
          ))}
          {!draft.sources.length && (
            <FieldRow p={p} name={sourceWord} keys={["sources"]} error={issues?.sources[0]}>
              <button
                type="button"
                className="fld srcfld__go"
                aria-label={t("edit.add_source_full")}
                onClick={onAddSource}
              >
                <span className="muted">{t("edit.add")}</span>
              </button>
            </FieldRow>
          )}
          {(fresh ? !showSummary : !began.lead) && summary}
          {rest.filter((f) => f.path !== "about").map(field)}
        </dl>
        {!fresh && <OwnRows p={p} />}
      </Unfold>
      {!lost && (
        <button
          type="button"
          className="morebtn facts__all"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onWide(!open)}
        >
          {open ? t("page.less") : t("page.all_fields")}
          <Icon name="down" size={14} className="turns" />
        </button>
      )}
      {parts.links}
    </>
  );
}
