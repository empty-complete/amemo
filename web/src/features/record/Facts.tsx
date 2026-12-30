// Rows «word – value» under the text of a record (FINAL 3.5): the values of a thing with a link to the record each came
// from, the bibliography of a document, when it is valid, its other names, its code, its tags. Only filled ones, always
// in this order.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { usePageMemory } from "../../app/tabs/memory";
import { dayOf } from "../../ui/day";
import { formatDate, formatValue, type ValueLike } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText, useText } from "../../ui/lang";
import { drawTitle } from "../../ui/textMarks";
import { recordPath } from "../records/RecordLinks";
import { Words } from "../review/DiffFields";
import { type Op, words } from "../versions/changes";
import type { TypedFact } from "../write/proposal";
import "./i18n/load";

/** Only a document has a bibliography. */
const CardRows = lazy(() => import("../documents/card/CardRows"));

type View = components["schemas"]["RecordView"];

export type Value = ValueLike & {
  property: string;
  label?: LangString;
  qualifiers?: (ValueLike & { property: string; label?: LangString })[];
};
type Payload = {
  kind?: string;
  content?: { values?: Value[] | null } | null;
  aliases?: string[] | null;
  codes?: string[] | null;
  tags?: string[] | null;
  valid_from?: string | null;
  valid_to?: string | null;
  bib?: object | null;
};

/** So many values stand at once, the rest under «Ещё 19 ⌄». */
const FIRST = 5;

const payloadOf = (view: View | undefined) => view?.payload as Payload | undefined;

/** The one value a record is about: that of a fact or of a parameter. It stands large over the text. */
export const mainValue = (payload: unknown): Value | undefined => {
  const p = payload as Payload | undefined;
  return p?.kind === "fact" || p?.kind === "parameter" ? p.content?.values?.[0] : undefined;
};

/** What holds for a value, in words: «на последних 15 метрах». */
export const conditionOf = (v: Value, lang: string) =>
  (v.qualifiers ?? [])
    .map((x) => `${pickText(x.label, lang)} ${formatValue(x, lang)}`.trim())
    .filter(Boolean)
    .join(", ");

const cap = (s: string, lang: string) => s.charAt(0).toLocaleUpperCase(lang) + s.slice(1);

type Row = { key: string; name: string; value: string; ref?: string };
/** A property of the kind that no record says yet, and the unit it is measured in. */
export type Blank = { property: string; name: string; unit?: string };
const isBlank = (f: components["schemas"]["CardField"]) =>
  (f.state === "missing" || f.state === "asked") && !f.inherited_from;

/** The values of a record in rows, and the records about it they stand in: those are not named a second time among the
 * links. refs is absent while they are asked. now: the record of today; an older version has only its own. typed: the
 * values that wait here (Draft.facts). */
export function useValues(view: View, now: boolean, typed: readonly TypedFact[] = []) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { text } = useText();
  const card = useQuery({ ...q.card(view.ref), enabled: now });
  const props = useQuery(q.vocab("property"));
  const nameOf = (code: string, own?: string | null) => {
    const known = props.data?.find((p) => p.code === code);
    return cap(own || text(known?.label) || code.replaceAll("_", " "), lang);
  };
  const p = payloadOf(view);
  const own = (p?.content?.values ?? []).slice(mainValue(p) ? 1 : 0);
  const rows: Row[] = own.map((v, i) => ({
    key: `own ${v.property} ${i}`,
    name: nameOf(v.property, pickText(v.label, lang)),
    value: [formatValue(v, lang), conditionOf(v, lang)].filter(Boolean).join(" "),
  }));
  const add = (property: string, label: string | undefined, value: unknown, ref: string | undefined) => {
    const said = formatValue(value as ValueLike | null, lang);
    if (said)
      rows.push({ key: `${ref} ${property} ${said}`, name: nameOf(property, label), value: said, ref });
  };
  if (now) {
    for (const f of card.data?.fields ?? []) {
      if (f.state === "known") add(f.property, f.label, f.value, f.atoms?.[0]);
      // two records say different things: both stand, each leads to its own
      if (f.state === "conflict")
        for (const c of (f.candidates ?? []) as { atom?: string; value?: unknown }[])
          add(f.property, f.label, c.value, c.atom);
      const mine = isBlank(f) && typed.find((x) => x.property === f.property);
      if (mine) add(f.property, f.label, mine.value, undefined);
    }
    for (const x of (card.data?.extra ?? []) as { atom: string; property: string; value?: unknown }[])
      add(x.property, undefined, x.value, x.atom);
  }
  const blanks: Blank[] = (card.data?.fields ?? []).filter(isBlank).map((f) => {
    const known = props.data?.find((x) => x.code === f.property) as { unit?: string | null } | undefined;
    const unit = (f.default as ValueLike | null | undefined)?.unit ?? known?.unit;
    return { property: f.property, name: nameOf(f.property, f.label), unit: unit ?? undefined };
  });
  // a value of the thing over this one is not said in a record about this one
  const over = new Set((card.data?.fields ?? []).flatMap((f) => (f.inherited_from ? (f.atoms ?? []) : [])));
  const refs =
    now && card.isPending ? undefined : rows.flatMap((r) => (r.ref && !over.has(r.ref) ? [r.ref] : []));
  return { rows: rows.filter((r) => r.value), refs, blanks, valid: validText(p, t, lang) };
}

type T = ReturnType<typeof useTranslation>["t"];

function validText(p: Payload | undefined, t: T, lang: string): string {
  // a typed text may hold what is no day yet
  const day = (x?: string | null) => {
    const real = x && dayOf(x, lang);
    return real ? formatDate(real, lang) : (x ?? "");
  };
  const [from, to] = [day(p?.valid_from), day(p?.valid_to)];
  if (from && to) return t("page.valid_both", { from, to });
  return from ? t("page.valid_from", { from }) : to ? t("page.valid_to", { to }) : "";
}

/** Words of one line against those that stood there. */
export function Change({ was, now }: { was: string | undefined; now: string }) {
  return was === undefined || was === now ? now : <Words pieces={words(was, now)} />;
}

/** Things of one sort against those that stood there: what went stands struck, what came underlined. */
function things(was: readonly string[] | undefined, now: readonly string[]): { text: string; op: Op }[] {
  const old = was ?? now;
  return [
    ...old.filter((x) => !now.includes(x)).map((text) => ({ text, op: "del" as const })),
    ...now.map((text) => ({ text, op: old.includes(text) ? ("same" as const) : ("add" as const) })),
  ];
}

export function FactRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="facts__row">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Things({
  name,
  was,
  now,
  sign = "",
  draw = (text) => text,
}: {
  name: string;
  /** What stands before each one: «#». */
  sign?: string;
  /** Absent: nothing is compared. */
  was?: readonly string[];
  now?: readonly string[] | null;
  draw?: (text: string) => ReactNode;
}) {
  const all = things(was, now ?? []);
  if (!all.length) return null;
  return (
    <FactRow name={name}>
      {all.map(({ text, op }) => (
        <span key={`${op} ${text}`}>
          {op === "same" ? draw(text) : <Words pieces={[{ text: sign + text, op }]} />}
        </span>
      ))}
    </FactRow>
  );
}

/** The values of a thing: five at once, each leads to the record it stands in. */
export function ValueRows({
  rows,
  draw = (r) => drawTitle(r.value),
  onOpen,
}: {
  rows: readonly Row[];
  draw?: (row: Row) => ReactNode;
  /** The record of a value is opened by a plain press. */
  onOpen?: (ref: string) => void;
}) {
  const { t } = useTranslation();
  const [all, setAll] = usePageMemory("record.open.values", false);
  if (!rows.length) return null;
  const seen = all ? rows : rows.slice(0, FIRST);
  return (
    <>
      <dl className="facts">
        {seen.map((r) => (
          <FactRow key={r.key} name={r.name}>
            {r.ref ? (
              <Link
                className="facts__go"
                {...recordPath(r.ref)}
                onClick={(e) => !(e.ctrlKey || e.metaKey || e.shiftKey) && r.ref && onOpen?.(r.ref)}
              >
                {drawTitle(r.value)}
              </Link>
            ) : (
              <span>{draw(r)}</span>
            )}
          </FactRow>
        ))}
      </dl>
      {rows.length > FIRST && (
        <button type="button" className="morebtn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("page.less") : t("page.more_n", { count: rows.length - FIRST })}
          <Icon name="down" size={14} className="turns" />
        </button>
      )}
    </>
  );
}

export function Facts({
  view,
  base,
  values,
}: {
  view: View;
  /** The version the shown one is compared with. */
  base?: View;
  values: ReturnType<typeof useValues>;
}) {
  const { t } = useTranslation();
  const p = payloadOf(view);
  const was = payloadOf(base);
  const before = useValues(base ?? view, false);
  const old = base ? new Map(before.rows.map((r) => [r.name, drawTitle(r.value)])) : undefined;
  const rows = [
    ...values.rows,
    // a value that went, in its own row
    ...(base ? before.rows.filter((r) => !values.rows.some((x) => x.name === r.name)) : []),
  ];
  const lost = (r: Row) => !!base && !values.rows.includes(r);
  const valid = base ? before.valid : values.valid;
  const names = [p?.aliases, p?.codes, p?.tags, was?.aliases, was?.codes, was?.tags];
  const rest = !!values.valid || !!valid || names.some((x) => x?.length);
  return (
    <>
      <ValueRows
        rows={rows}
        draw={(r) => {
          const said = drawTitle(r.value);
          return <Change was={lost(r) ? said : old && (old.get(r.name) ?? "")} now={lost(r) ? "" : said} />;
        }}
      />
      {p?.kind === "document" && (p.bib || was?.bib) && (
        <Suspense fallback={null}>
          <CardRows payload={view.payload as never} base={base?.payload as never} />
        </Suspense>
      )}
      {rest && (
        <dl className="facts">
          {(values.valid || valid) && (
            <FactRow name={t("page.valid")}>
              <span>
                <Change was={base && valid} now={values.valid} />
              </span>
            </FactRow>
          )}
          <Things name={t("page.names")} was={was && (was.aliases ?? [])} now={p?.aliases} />
          <Things name={t("page.code")} was={was && (was.codes ?? [])} now={p?.codes} />
          <Things
            name={t("page.tags")}
            sign="#"
            was={was && (was.tags ?? [])}
            now={p?.tags}
            draw={(tag) => (
              <Link className="facts__tag" to="/records" search={{ tag: [tag] } as never}>
                #{tag}
              </Link>
            )}
          />
        </dl>
      )}
    </>
  );
}
