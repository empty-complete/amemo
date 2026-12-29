// Документ правки + шаблон вида → предложение check.submit (новая запись или ревизия) и обратно — замечания к полям.
// Текст — в слот языка (ui/lang): правка — в тот слот, из которого текст показан при открытии (Draft.slots),
// новое — в слот по буквам самого текста (textLang), а не по языку интерфейса.
import { issueText } from "../../api/issues";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import {
  hasText,
  LANGS,
  type Lang,
  type LangString,
  langOf,
  pickText,
  slotFor,
  slotOf,
  textLang,
  withText,
} from "../../ui/lang";
import { namedLinks, wikiTitles } from "../../ui/textMarks";
import { oneText, ownDescription, sameText, textPieces, wholeText, withDecision } from "../../ui/textOf";
import { slug } from "../kinds/slug";
import { same } from "../live/fields";
import type { Deviation } from "../team-work/deviation";
import { type Bib, putCard, type TypedCard } from "./card";
import type { Session } from "./session";
import { bodyTags } from "./tokens";

export type Template = components["schemas"]["TemplateView"];
export type FormField = components["schemas"]["FormField"];
export type CheckIssue = components["schemas"]["CheckIssue"];

export interface Quantity {
  amount?: number | null;
  lower_bound?: number | null;
  upper_bound?: number | null;
  value_text?: string | null;
  unit?: string | null;
  property?: string | null;
  value_state?: "unknown" | null;
}
export type FieldValue = string[] | string | Quantity | { from?: string; to?: string } | null | undefined;
interface Qualifier {
  property: string;
  label?: LangString;
  value_text?: string;
}
export interface DraftSource {
  prefix?: string;
  suffix?: string;
  identifier?: string;
  object: string;
  object_name?: string;
  object_version: number;
  digest?: string;
  edition?: string;
  /** The card of the edition as the draft shows it (lit-19); not sent. */
  edition_label?: string;
  role?: "primary" | "secondary" | "derived";
  media_type?: string | null;
  selectors: { type: string; value: string; label?: string }[];
  quote?: string | null;
}
/** A link typed in the session of a text: incoming, when it goes from the other record to this one. */
export interface Tie {
  rel: string;
  incoming?: true;
  other: { ref: string; label: string; kind: string };
}
/** A link of the base that goes with the end of the session (POST /links/{id}/withdraw). */
export interface Untied {
  id: string;
  ref: string;
}
/** A record begun from a field of this text and not written yet (asked.ts). */
export interface Asked {
  /** The key of its own text. */
  key: string;
  /** The name typed in the field. */
  label: string;
  /** The field it goes into: `values.<key of the form>` or `links.<rel>`. */
  at: string;
}
/** A value of the thing typed on its page: it becomes a parameter, a record of its own about the thing. */
export interface TypedFact {
  property: string;
  /** The name of the property. */
  label: string;
  raw: string;
  value: Quantity;
  /** The record already made of it, and its revision: a value typed over since changes that one. */
  made?: { id: string; n: number };
}
/** «Решили», ушедшее со сменой вида в тексты записи (decisionIn). */
export interface Joined {
  /** Слова каждой смены вида по языкам: их место — в конце текста на том же языке. */
  said: LangString[];
  /** Они же, как ещё могут стоять в поле: записанные и набранные. Другие слова там — чужие, и остаются. */
  was: LangString[];
  /** Тексты целиком, как их выбрали при соединении версий. */
  texts?: LangString;
}
export interface Draft {
  kind: string;
  target: "atom" | "entity";
  label: string;
  summary: string;
  /** The short text as it was opened, when it only repeated the title: while it stands so, it goes with the title. */
  echo?: string;
  body: string;
  decided?: string; // «Решили» записанного отклонения (description)
  joined?: Joined; // «Решили» уже в тексте, даже если его затем стёрли: второй раз не добавляется
  values: Record<string, FieldValue>;
  /** Fields outside the current kind, by payload path. Only the draft keeps them. */
  heldValues?: Record<string, FieldValue>;
  /** was: the stored value of the row where its text does not tell it: an amount, or one of several values. */
  extra: { property: string; label: string; value: string; was?: Qualifier }[];
  /** Own properties taken away with ×: without this the stored ones would stay. */
  removed?: string[];
  sources: DraftSource[];
  basis?: "author" | "default" | "assumed";
  derived_from?: string[];
  /** Edit: the slot each text was shown from when the record was opened. A switch of the interface language
   * before saving must not move the text into another slot or overwrite the other language. */
  slots?: Partial<Record<TextKey, Lang>>;
  /** Правка: ревизия записи, от которой начат черновик. Черновик хранится и после ухода со страницы — служба
   * сверит этот номер с текущей ревизией и откажет (revision_stale), если запись за это время изменили. */
  revision?: number;
  /** The text field holds all the words of the record. Absent in drafts of 0.1.0a19: what stood in description was
   * not in it (upgraded). */
  whole?: boolean;
  /** The shared copy has its own texts in both languages, even before its revision is read. */
  copied?: Partial<Record<TextKey, LangString>>;
  /** [[Link]] picks: the label (trimmed, lower case) → the record chosen for it. Stored with the draft, so a
   * restored draft links to the record that was picked, not to the first record with the same name. Absent in
   * drafts saved before 0.1.0a19. */
  wiki?: Record<string, string>;
  /** Links the kind asks for (Template.links) and a preset one such as `answers`: rel → the records picked. Only
   * new links are sent; an existing link is withdrawn in link review. */
  links?: Record<string, string[]>;
  /** A stored record: links added on its page in this session. They go out with the text, or alone. */
  ties?: Tie[];
  /** A stored record: links of the base taken away on its page in this session. */
  untied?: Untied[];
  /** Values of the thing that go with it as records of their own. */
  facts?: TypedFact[];
  /** The bibliography of a document, typed on its page: the whole block. */
  card?: TypedCard;
  /** What a deviation says besides its text: it has a form of its own (team-work/DeviationForm.tsx). */
  deviation?: Deviation;
  /** What was pasted into the text (pasted.ts): the places of these pieces go with the save. */
  pasted?: string[];
  /** A new record with a key of its own: the key of the place it was begun at; not sent. */
  beside?: string;
  /** A new record: the text its kind has put in, to the letter (drafts.withStart); not sent. */
  start?: string;
  /** The records begun from the fields of this text: each goes into its field once it is written; not sent. */
  asked?: Asked[];
  /** A new record begun from a field of another text: the kinds that field takes, none: any, and the crystal of that
   * text; not sent. */
  wanted?: { kinds: string[]; crystal?: string };
  /** A stored record: who types, over what, and what became of the text. Absent in drafts of 0.1.0a19; not sent. */
  session?: Session;
  /** The text lies aside under a key of its own (session.setAside), why and since when. was: removed from «Черновики»,
   * where it lay aside already. */
  kept?: { as: LaidAs; at: number; was?: LaidAs };
}
export type LaidAs = "undone" | "removed" | "private" | "other";
export interface Proposal {
  target: "atom" | "entity";
  payload: Record<string, unknown>;
  record_id: string | null;
  base_revision?: number;
  restore_revision?: number;
  /** A text once written together, now saved alone: it goes without a signature. */
  room?: string;
}
export interface LinkProposal {
  src: string;
  dst: string;
  rel: string;
}

export const emptyDraft = (kind = "note", target: "atom" | "entity" = "atom"): Draft => ({
  kind,
  target,
  label: "",
  summary: "",
  body: "",
  values: {},
  extra: [],
  sources: [],
});

type TextKey = "label" | "summary_plain" | "body" | "description";

/** Back in the room or over a new revision, the other languages come from there. A change of kind may also
 * have taken its starting texts from the copy (decisionIn, upgraded). */
export function withoutCopy(d: Draft): Draft {
  if (!d.copied) return d;
  const joined = d.joined?.texts ? { ...d.joined, texts: undefined } : d.joined;
  return { ...d, copied: undefined, joined };
}

/** У нового вида нет отдельного поля «Решили»: его слова переходят в текст прямо в редакторе. base — запись, в общем
 * тексте — поля комнаты (без слов, что уже ушли в текст: SharedFields.left), live — его язык. Пока записи нет под
 * рукой, слова ждут в decided (upgraded). */
export function withKind(d: Draft, kind: string, base?: Record<string, unknown>, live?: Lang): Draft {
  if (ownDescription({ kind })) {
    if (kind === d.kind) return d;
    const next = { ...d, kind, decided: d.decided ?? "" };
    // в общем тексте поле бывает уже занято: его слова видны в «Решили», а не стираются пустым
    return live && d.decided === undefined ? withWords(next, base?.description as LangString) : next;
  }
  if (d.decided === undefined || !base) return { ...d, kind };
  return decisionIn({ ...d, kind }, base, i18n.language, live);
}

/** Черновик, в чей текст ушло «Решили»: набранное человеком и записанное на другом языке. */
function decisionIn(d: Draft, base: Record<string, unknown> | undefined, lang: string, live?: Lang): Draft {
  const { body: at, description } = typedSlots(d, lang) ?? {};
  const own = ownDescription(base);
  const there = (base?.description ?? {}) as LangString;
  // записанное берём один раз: из текста его могли уже и стереть
  const stored = d.joined ? {} : (d.copied?.description ?? (own ? there : {}));
  const of = description ?? slotOf(there, lang) ?? langOf(lang);
  const said: LangString = d.decided === undefined ? stored : { ...stored, [of]: d.decided };
  // набранное над заметкой и стёртое: из общего текста оно ещё должно уйти
  if (!own && !d.copied?.description && !said[of]?.trim() && !(live && there[of]))
    return { ...d, decided: undefined };
  const shown = live ?? at ?? of;
  const body = d.copied?.body ?? (base?.body as LangString | undefined);
  const texts = { ...body, ...d.joined?.texts, [shown]: d.body };
  const joined: Joined = {
    texts: d.joined?.texts ?? d.copied?.body,
    said: [...(d.joined?.said ?? []), said],
    was: [...(d.joined?.was ?? []), own && !d.joined ? there : { [of]: there[of] }, said],
  };
  const slots = { ...d.slots, body: d.slots?.body ?? shown };
  return { ...d, body: withDecision(texts, said, shown)[shown] ?? "", slots, decided: undefined, joined };
}

/** Слова поля «Решили», которых смена вида не брала: их набрал другой, и молча они не уходят. */
export function decisionLeft(description: unknown, joined?: Joined): LangString | undefined {
  const words = (description ?? {}) as LangString;
  const left = LANGS.filter((x) => words[x]?.trim() && !joined?.was.some((w) => w[x] === words[x]));
  return left.length ? (Object.fromEntries(left.map((x) => [x, words[x]])) as LangString) : undefined;
}

/** Черновик с этими словами в «Решили»; у вида без такого поля они ждут там своего места в тексте (upgraded). */
export function withWords(d: Draft, words: LangString | undefined, lang: string = i18n.language): Draft {
  const slot = slotOf(words, d.slots?.description ?? lang);
  return slot ? { ...d, decided: words?.[slot], slots: { ...d.slots, description: slot } } : d;
}

/** Тексты записи со словами «Решили», которые ушли в них. Тот, что правит человек (shown), стоит в черновике. */
function joinedTexts(body: unknown, joined: Joined, shown: Lang): LangString {
  const texts = { ...((joined.texts ?? body) as LangString | undefined) };
  return joined.said.reduce((to, said) => withDecision(to, said, shown), texts);
}

/** Все тексты записи base с набранным в черновике; shown — язык, на котором его правят. */
export function draftTexts(d: Draft, base: Record<string, unknown>, shown: Lang): LangString {
  const body = d.copied?.body ?? oneText(base).body;
  const joined = ownDescription(base) || d.copied ? d.joined : undefined;
  const texts = joined ? joinedTexts(body, joined, shown) : (body as LangString);
  return { ...texts, [shown]: d.body };
}

/** «Решили» формы — в поле записи; у вида без него поле остаётся как есть. */
export function putDecided(payload: Record<string, unknown>, d: Draft, lang: string = i18n.language) {
  if (!ownDescription(d) || d.decided === undefined) return;
  putText(payload, "description", d.decided, lang, d.slots?.description);
}

/** Текст value в поле key тела: в слот правки (fixed — слот, показанный при открытии), новый текст — в слот
 * по его буквам; пустой — слот убирается, а без текста в слотах — и поле. Другие слоты остаются как были. */
function putText(payload: Record<string, unknown>, key: string, value: string, lang: string, fixed?: Lang) {
  const raw = payload[key] as LangString | null | undefined;
  const cur = raw && typeof raw === "object" ? raw : null;
  const slot = fixed && LANGS.includes(fixed) ? fixed : slotFor(cur, value, lang);
  const next: LangString = {};
  for (const x of LANGS) if (typeof cur?.[x] === "string") next[x] = cur?.[x] as string;
  if (value.trim()) next[slot] = value;
  else delete next[slot];
  if (hasText(next)) payload[key] = next;
  else delete payload[key];
}
const echoes = (summary: string, echo: string | undefined) => echo !== undefined && summary === echo;
/** The short text a person reads as one of its own: one that only repeated the title is not. */
export const ownGist = ({ summary, echo }: Pick<Draft, "summary" | "echo">) =>
  echoes(summary, echo) ? "" : summary;

/** The short text as it is written. One that only repeated the title takes the new one, in the language that was
 * edited: the old title would be read as a paragraph. It is not left empty: a record without it is refused
 * (template has_label), and a server takes a shared text only as its room holds it. No page shows the title twice
 * (summaryOf). */
function gistOf(d: Draft, base: Record<string, unknown>, stored: Draft | null): string {
  const slot = d.slots?.summary_plain ?? stored?.slots?.summary_plain;
  if (!slot || !echoes(d.summary, d.echo ?? stored?.echo)) return d.summary;
  const there = (base.summary_plain as LangString | undefined)?.[slot] ?? "";
  return sameText(there, d.label) ? there : d.label;
}

/** Слоты полей черновика, с теми, что набраны в пустом поле: их слот — по буквам текста, как запишет его putText. */
export function typedSlots(d: Draft, lang: string = i18n.language): Draft["slots"] {
  const texts = { label: d.label, summary_plain: d.summary, body: d.body, description: d.decided ?? "" };
  const typed = (Object.keys(texts) as TextKey[]).filter((k) => !d.slots?.[k] && texts[k].trim());
  return { ...Object.fromEntries(typed.map((k) => [k, textLang(texts[k], lang)])), ...d.slots };
}

/** Имя новой записи внутри пакета (`@[a-z0-9_]+`). */
export const NEW_REF = "@n0";
/** The key of a [[label]] in Draft.wiki. */
export const wikiKey = (label: string) => label.trim().toLowerCase();

/** The rows the page of every record has under its text (record/Facts.tsx). A kind may not ask for them in its form:
 * they are edited in their places all the same, and the service takes them on any atom. */
const PAGE: FormField[] = [
  { key: "valid_from", path: "valid_from", type: "date", label: {} },
  { key: "aliases", path: "aliases", type: "tags", label: {} },
  { key: "codes", path: "codes", type: "tags", label: {} },
  { key: "tags", path: "tags", type: "tags", label: {} },
];
/** The kinds that are about one value: it stands large over the text. */
export const VALUED: ReadonlySet<string> = new Set(["fact", "parameter"]);
const VALUE: FormField = { key: "value", path: "content.values", type: "quantity", label: {} };

/** The fields of a record of this kind: those of its form, and those of its page the form does not name. */
export function fieldsOf(t: Template | undefined): FormField[] {
  if (!t) return [];
  const paths = new Set(t.form.map((f) => f.path));
  const valued = t.form.some((f) => f.path.startsWith("content.values"));
  return [
    ...t.form,
    ...(VALUED.has(t.code) && !valued ? [VALUE] : []),
    ...PAGE.filter((f) => !paths.has(f.path)),
  ];
}

/** A change of kind can rename a field or show only the beginning of a period. base — the stored record: a form with
 * one day does not show its end, and an end emptied by hand must not come back from there. */
export function fieldsForKind(
  d: Draft,
  from: Template | undefined,
  to: Template,
  base?: Record<string, unknown>,
): Draft {
  const paths = new Map(fieldsOf(from).map((f) => [f.key, f]));
  const fields = fieldsOf(to);
  const held = new Map(Object.entries<FieldValue>(d.heldValues ?? {}));
  for (const [key, value] of Object.entries(d.values)) {
    const f = paths.get(key);
    if (f?.type === "period") {
      const period = value as { from?: string; to?: string } | null;
      held.set(f.path, period?.from);
      if (period?.to) held.set("valid_to", period.to);
      else if (base?.valid_to) held.set("valid_to", "");
      else held.delete("valid_to");
    } else held.set(f?.path ?? key, value);
  }
  if (!held.has("valid_to") && typeof base?.valid_to === "string") held.set("valid_to", base.valid_to);
  const values: Draft["values"] = {};
  for (const f of fields) {
    if (f.type === "period" && (held.has(f.path) || held.has("valid_to"))) {
      const start = held.get(f.path);
      const end = held.get("valid_to");
      values[f.key] = {
        ...(typeof start === "string" && { from: start }),
        ...(typeof end === "string" && { to: end }),
      };
      held.delete("valid_to");
    } else if (held.has(f.path)) values[f.key] = held.get(f.path);
    held.delete(f.path);
  }
  return {
    ...d,
    values,
    heldValues: held.size ? Object.fromEntries(held) : undefined,
    asked: askedForKind(d, from, to),
  };
}

/** A waiting field follows its path, even if the new kind names it differently. */
export function askedForKind(d: Draft, from: Template | undefined, to: Template | undefined) {
  const fields = fieldsOf(to);
  const asked = d.asked?.flatMap((a) => {
    if (a.at.startsWith("links.")) return [a];
    const key = a.at.slice("values.".length);
    const path = from?.form.find((f) => f.key === key)?.path ?? key;
    const field = fields.find((f) => f.path === path && (f.type === "object" || f.type === "record"));
    return field ? [{ ...a, at: `values.${field.key}` }] : [];
  });
  return asked?.length ? asked : undefined;
}

const propIn = (path: string) => path.match(/\[property=([^\]]+)\]/)?.[1] ?? null;
const propOf = (f: FormField) => propIn(f.path) ?? f.key;

/** The code of an own property by its name, in the letters the service takes and free in this record. */
export function propertyCode(name: string, extra: Draft["extra"], t?: Template): string {
  const form = fieldsOf(t).filter((f) => f.path.startsWith("qualifiers"));
  const taken = new Set([...extra, ...(t?.added ?? [])].map((x) => x.property).concat(form.map(propOf)));
  const code = slug(name);
  let free = code;
  for (let n = 2; taken.has(free); n++) free = `${code}_${n}`;
  return free;
}

const hasAmount = (q: Quantity) =>
  q.amount != null || q.lower_bound != null || q.upper_bound != null || !!q.value_text || !!q.value_state;
const noValue = (v: FieldValue) => v == null || v === "" || (Array.isArray(v) && v.length === 0);
/** Whether a field of the form stands empty: a quantity that has its name alone is empty too. */
export const isEmpty = (f: FormField, v: FieldValue) =>
  f.path.startsWith("content.values") ? !hasAmount((v ?? {}) as Quantity) : noValue(v);

/** The stored values a field of the form shows the first one of: those of its property, or all when it names none. */
export function storedValues(f: FormField, payload: Record<string, unknown>): unknown[] {
  if (f.path.startsWith("content.values")) {
    const all = (payload.content as { values?: Quantity[] } | null | undefined)?.values ?? [];
    const named = f.property ?? propIn(f.path);
    return named ? all.filter((x) => x.property === named) : all;
  }
  if (!f.path.startsWith("qualifiers")) return [];
  return ((payload.qualifiers ?? []) as Qualifier[]).filter((q) => q.property === propOf(f));
}

/** The form shows one value of a property, the first one: that one is replaced (null: taken away), and the others the
 * record has stay as they are. */
function replaced<T>(all: T[], at: number, next: T | null): T[] {
  const own = next ? [next] : [];
  if (at < 0) return [...all, ...own];
  const others = (part: T[]) => part.filter((x) => !next || !same(x, next));
  return [...others(all.slice(0, at)), ...own, ...others(all.slice(at + 1))];
}

/** The shown value is out of the record already (toProposal, gone): a new one stands before the others, where the form
 * shows it. */
function inFront<T>(all: T[], at: number, next: T | null): T[] {
  if (!next) return all;
  const others = (part: T[]) => part.filter((x) => !same(x, next));
  return at < 0 ? [...all, next] : [...others(all.slice(0, at)), next, ...others(all.slice(at))];
}

/** Значение формы — в тело записи по пути FormField.path. null — a text merged without the field: every value goes.
 * was: the stored value the field was filled from; gone: that one is out of the record already. */
function put(
  payload: Record<string, unknown>,
  f: FormField,
  v: FieldValue,
  { was, gone = false }: { was?: FieldValue; gone?: boolean } = {},
) {
  const empty = noValue(v);
  const lay = gone ? inFront : replaced;
  if (f.path.startsWith("content.values")) {
    const q = (v ?? {}) as Quantity;
    const content = (payload.content ?? {}) as { values?: Quantity[] };
    const named = f.property ?? propIn(f.path);
    const property = q.property ?? named ?? "value";
    const all = content.values ?? [];
    const next = hasAmount(q)
      ? ({ property, ...strip(q), unit: q.unit ?? f.unit ?? undefined } as Quantity)
      : null;
    // a field that names no property shows the first value of all: under another name it is still that one
    const first = !named && all.length > 0 && (gone || was != null);
    const own = first ? 0 : all.findIndex((x) => x.property === property);
    if (v !== null) content.values = lay(all, own, next);
    else content.values = named ? all.filter((x) => x.property !== named) : [];
    if (content.values.length) payload.content = content;
    else delete payload.content;
    return;
  }
  if (f.path.startsWith("qualifiers")) {
    const property = propOf(f);
    const all = (payload.qualifiers ?? []) as Qualifier[];
    const own = all.findIndex((q) => q.property === property);
    const label = all[own]?.label;
    const next = empty ? null : { property, ...(label ? { label } : {}), value_text: String(v) };
    if (v !== null) payload.qualifiers = lay(all, own, next);
    else payload.qualifiers = all.filter((q) => q.property !== property);
    return;
  }
  if (f.type === "period") {
    const p = (v ?? {}) as { from?: string; to?: string };
    if (p.from) payload.valid_from = p.from;
    else delete payload.valid_from;
    if (p.to) payload.valid_to = p.to;
    else delete payload.valid_to;
    return;
  }
  if (empty) delete payload[f.path];
  else payload[f.path] = v;
}

const strip = (q: Quantity) =>
  Object.fromEntries(
    Object.entries(q).filter(([k, x]) => x != null && x !== "" && k !== "property"),
  ) as Quantity;

/** A draft of 0.1.0a19 over the record it was begun from: the words of description, which its form never showed as the
 * text, come into the text after what was typed there. The plain sentence it took from them goes: it was a copy. */
export function upgraded(
  d: Draft,
  base: Record<string, unknown> | undefined,
  lang: string = i18n.language,
): Draft {
  if (d.copied && ownDescription(base) && !d.joined && !hasText(d.copied.description)) {
    // The room already moved (or erased) the decision. Only now do we know which words it replaced.
    const was = [(base?.description ?? {}) as LangString];
    return { ...d, joined: { said: [], was, texts: d.copied.body ?? {} } };
  }
  const waits = d.decided !== undefined || (ownDescription(base) && !d.joined);
  if (waits && !ownDescription(d)) return decisionIn(d, base, lang);
  const record = base && oneText(base);
  if (d.whole || !record || record === base) return d;
  const slot = d.slots?.body ?? slotOf(record.body as LangString, lang) ?? undefined;
  const other = base.description as LangString;
  const copied =
    !hasText(base.summary_plain as LangString) && LANGS.some((x) => sameText(other[x] ?? "", d.summary));
  return {
    ...d,
    summary: copied ? "" : d.summary,
    body: wholeText({ body: d.body, description: pickText(other, slot ?? lang) }),
    slots: { ...d.slots, ...(slot ? { body: slot } : {}) },
    whole: true,
  };
}

/** Документ → Proposal. base — текущее тело при правке: неизвестные форме поля и другие языковые слоты
 * сохраняются; lang — язык правки (по умолчанию — интерфейса). gone: fields emptied in the form whose value is out of
 * base already (a shared text): the next value of the property was never shown, and stays. Слова из description
 * уходят в текст: в форме они уже стоят там (ui/textOf, oneText). */
export function toProposal(
  draft: Draft,
  t: Template | undefined,
  opts: {
    recordId?: string | null;
    base?: Record<string, unknown>;
    resolve?: (label: string) => string | undefined;
    lang?: string;
    gone?: ReadonlySet<string>;
  } = {},
): { proposal: Proposal; links: LinkProposal[] } {
  const lang = opts.lang ?? i18n.language;
  const typed = upgraded(draft, opts.base, lang);
  const stored = opts.base ? fromPayload(opts.base, t, typed.target, lang, typed.slots) : null;
  const old = stored?.label;
  // При переименовании не возвращаем скрытое повторение заголовка. Единственный абзац остаётся.
  const [first] = old && !sameText(old, typed.label) ? textPieces({ label: old, body: typed.body }) : [];
  const d = first?.skip ? { ...typed, body: first.text } : typed;
  const base: Record<string, unknown> = opts.base ?? {};
  const textless = t?.body === "none" && !d.joined;
  const payload = structuredClone(textless ? base : oneText(base));
  if (d.copied) Object.assign(payload, d.copied);
  if (d.joined && (ownDescription(base) || d.copied)) {
    payload.body = joinedTexts(base.body, d.joined, typedSlots(d, lang)?.body ?? langOf(lang));
    const left = ownDescription(base) && decisionLeft(base.description, d.joined);
    if (left) payload.description = left;
    else delete payload.description;
  }
  // объект — атом предустановленного вида: тело всегда атомное, старое entity_class уходит (objects-as-atoms)
  delete payload.entity_class;
  payload.kind = d.kind;
  putText(payload, "label", d.label, lang, d.slots?.label);
  putText(payload, "summary_plain", gistOf(d, base, stored), lang, d.slots?.summary_plain);
  if (!textless || base.kind !== d.kind)
    putText(payload, "body", textless ? "" : d.body, lang, d.slots?.body);
  putDecided(payload, d, lang);
  // без шаблона (ещё не загрузился) простые ключи — это и есть пути в теле: about, tags, valid_from
  const form = t
    ? fieldsOf(t)
    : Object.keys(d.values).map((k) => ({ key: k, path: k, type: "text" }) as FormField);
  // a field that stands as the stored record fills it is not touched: the record may have more than the form shows
  const shown: Draft["values"] = stored?.values ?? {};
  const asStored = (f: FormField) =>
    f.key in shown && d.values[f.key] !== null && same(d.values[f.key], shown[f.key]);
  for (const f of form) {
    if (!(f.key in d.values) || asStored(f)) continue;
    // after a change of the kind the form was empty there: what the new form would show was not on the screen
    const was = stored?.kind === d.kind ? shown[f.key] : undefined;
    put(payload, f, d.values[f.key], { was, gone: opts.gone?.has(f.key) });
  }
  // the end of a period typed under another kind: this form has no row for it, the page of the record shows it
  const end = d.heldValues?.valid_to;
  if (typeof end === "string" && !form.some((f) => f.type === "period")) {
    if (end) payload.valid_to = end;
    else delete payload.valid_to;
  }
  // a field of the form that names the same property and is filled has written its value above: a row of that name
  // (left from the kind of before) or its × takes nothing away from it
  const filled = new Set(form.filter((f) => f.path.startsWith("qualifiers") && d.values[f.key]).map(propOf));
  const rows = d.extra.filter((x) => !filled.has(x.property));
  const removed = (d.removed ?? []).filter((x) => !filled.has(x));
  if (rows.length || removed.length) {
    const own = new Set([...rows.map((x) => x.property), ...removed]);
    const all = (payload.qualifiers ?? []) as Qualifier[];
    const carried = rows.map((x) => JSON.stringify(x.was));
    const free = all.filter((q) => !carried.includes(JSON.stringify(q)));
    // a row of a draft that does not say its stored value: the next one of its property
    const nextOf = (property: string) => {
      const at = free.findIndex((q) => q.property === property);
      return at < 0 ? undefined : free.splice(at, 1)[0];
    };
    const next = [
      ...all.filter((q) => !own.has(q.property)),
      ...rows.flatMap((x) => {
        const was = x.was ?? nextOf(x.property);
        // not touched: as it is stored; the form shows only the text of a property, never its amount
        if (was && x.value.trim() === (was.value_text ?? "").trim()) return [was];
        if (!x.value.trim()) return [];
        const label = withText(was?.label, x.label, lang);
        return [{ property: x.property, label, value_text: x.value.trim() }];
      }),
    ];
    if (next.length || payload.qualifiers) payload.qualifiers = next;
  }
  if (d.sources.length) {
    payload.sources = d.sources.map(
      ({
        object_name: _name,
        media_type: _media,
        edition_label: _card,
        object,
        quote,
        selectors,
        ...pin
      }) => ({
        ...pin,
        // the stored source has no empty list: with it an untouched source looks changed in a merge
        ...(selectors?.length ? { selectors } : {}),
        ...(object ? { object: object.startsWith("obj:") ? object : `obj:${object}` } : {}),
        ...(quote ? { quote } : {}),
      }),
    );
    if (payload.basis === "author") delete payload.basis;
  } else {
    delete payload.sources;
    payload.basis = d.basis ?? (payload.basis as string | undefined) ?? "author";
  }
  if (d.derived_from?.length) payload.derived_from = d.derived_from;
  if (d.card && d.kind === "document") putCard(payload, d.card);
  // новой записи — имя в пакете: связи ссылаются на него, проверка ищет его в payload.ref
  if (!opts.recordId) payload.ref = NEW_REF;
  else delete payload.ref;
  const src = opts.recordId ?? NEW_REF;
  const links = namedLinks(d.body)
    .map((label) => opts.resolve?.(label))
    .filter((x): x is string => !!x)
    .map((dst) => ({ src, dst, rel: "see_also" }))
    .concat(
      Object.entries(d.links ?? {}).flatMap(([rel, refs]) =>
        refs.filter((dst) => dst !== src).map((dst) => ({ src, dst, rel })),
      ),
      tieLinks(src, d.ties),
    );
  // record_id в /submit — UUID записи без приставки atm:/ent: (контракт 4a)
  const recordId = opts.recordId ? opts.recordId.replace(/^(atm|ent):/, "") : null;
  const over = recordId && d.revision ? { base_revision: d.revision } : {};
  return { proposal: { target: "atom", payload, record_id: recordId, ...over }, links };
}

/** Something was typed on the page of a record that is no part of the record itself: a link, a value of the thing. */
export const typedBeside = ({ ties, untied, facts }: Pick<Draft, "ties" | "untied" | "facts">) =>
  !!ties?.length || !!untied?.length || !!facts?.length;
export const withoutBeside = (d: Draft): Draft => ({
  ...d,
  ties: undefined,
  untied: undefined,
  facts: undefined,
});

/** The typed links of a record as the service takes them. */
export const tieLinks = (src: string, ties: Tie[] = []): LinkProposal[] =>
  ties.map(({ rel, incoming, other }) =>
    incoming ? { src: other.ref, dst: src, rel } : { src, dst: other.ref, rel },
  );

/** Пояснение «простыми словами» ядро требует у каждого атома (шаблон has_label). Где человек его не дал —
 * заметка одной строкой, значение из карточки, — им становится заголовок: это и есть его слова.
 * Зовётся перед каждой отправкой /submit, чтобы правило жило в одном месте. */
export function withSummary<T extends { proposals: Proposal[] }>(body: T): T {
  return {
    ...body,
    proposals: body.proposals.map((p) => {
      const pl = p.payload as { label?: LangString; summary_plain?: LangString; bib?: unknown };
      if (p.restore_revision || p.target !== "atom" || hasText(pl.summary_plain) || !hasText(pl.label))
        return p;
      if (pl.bib) return p; // a card of a document says what it is by its bibliography
      return { ...p, payload: { ...p.payload, summary_plain: { ...pl.label } } };
    }),
  };
}

/** The text of a stored record in all its language slots; a new record has none. */
export function storedBodies(base: Record<string, unknown> | undefined): string[] {
  const b = base && oneText(base).body;
  if (typeof b === "string") return [b];
  if (b && typeof b === "object") return Object.values(b).filter((x): x is string => typeof x === "string");
  return [];
}

/** A draft left behind (the window was closed after «Готово», or others wrote the shared text since) over the record
 * as it is now. True: each field it changed since its own revision (begun) stands in the record so, with what a save
 * adds (a summary, the #tags of the text), and each link picked in it is there (linked). Strict: another order,
 * language or letter is news, and so is a field that waits for its record. */
export function saysNothingNew(
  left: Draft,
  t: Template,
  begun: Record<string, unknown>,
  current: Record<string, unknown>,
  linked: (ref: string, rel?: string) => boolean,
): boolean {
  // the words of description are the text on every side: their move into the body alone is no news
  const [d, was, now] = [upgraded(left, begun), oneText(begun), oneText(current)];
  const named = new Set(namedLinks(d.body).flatMap(wikiTitles).map(wikiKey));
  const picks = Object.entries(d.wiki ?? {}).filter(([label]) => named.has(label));
  const links = Object.entries(d.links ?? {}).flatMap(([rel, refs]) => refs.map((ref) => ({ rel, ref })));
  if (typedBeside(d) || d.asked?.length) return false;
  if (!picks.every(([, ref]) => linked(ref)) || !links.every((l) => linked(l.ref, l.rel))) return false;
  const field = (d.values.tags as string[] | undefined) ?? [];
  const before = new Set([...field, ...storedBodies(was).flatMap(bodyTags)].map((x) => x.toLowerCase()));
  const written = (now.tags as string[] | undefined) ?? [];
  // a save writes a tag as the pool spells it
  const tags = [...field, ...bodyTags(d.body).filter((x) => !before.has(x.toLowerCase()))].map(
    (x) => written.find((y) => y.toLowerCase() === x.toLowerCase()) ?? x,
  );
  const draft = tags.length ? { ...d, values: { ...d.values, tags } } : d;
  const { proposal } = toProposal(draft, t, { recordId: NEW_REF, base: was });
  const mine = proposal.payload;
  const sent = withSummary({ proposals: [proposal] }).proposals[0]?.payload ?? mine;
  const keys = new Set([...Object.keys(was), ...Object.keys(mine)]);
  keys.delete("ref");
  // the service gives every card a key of its own
  const cite = { "citation-key": (now.bib as Bib | undefined)?.["citation-key"] };
  const kept = (k: string) => (k === "bib" && sent.bib ? { ...cite, ...(sent.bib as Bib) } : sent[k]);
  return [...keys].every((k) => same(mine[k], was[k]) || same(kept(k), now[k]));
}

export interface FieldIssues {
  stale?: boolean;
  label?: string;
  body?: string;
  fields: Record<string, string>;
  sources: Record<number, string>;
  other: string[];
}

/** Замечания проверки → к полям формы: путь внутри предложения сопоставляется с FormField.path. */
export function issuesToFields(issues: CheckIssue[], t: Template | undefined): FieldIssues {
  const out: FieldIssues = { fields: {}, sources: {}, other: [] };
  for (const i of issues) {
    if (i.code === "revision_stale") out.stale = true;
    const p = i.path ?? "";
    const text = issueText(i);
    const src = p.match(/^sources\[(\d+)\]/);
    const field = fieldsOf(t).find(
      (f) =>
        p === f.path ||
        p.startsWith(f.path) ||
        (p.startsWith("content.values") && f.path.startsWith("content.values")),
    );
    if (p.startsWith("label")) out.label = text;
    else if (p.startsWith("body") || p.startsWith("summary_plain")) out.body = text;
    else if (src) out.sources[Number(src[1])] = text;
    else if (field) out.fields[field.key] = text;
    else out.other.push(text);
  }
  return out;
}

/** Тело записи → документ правки по форме шаблона (обратный путь для правки своей записи); текст — на языке
 * lang с заменой (по умолчанию — интерфейса), тот же слот toProposal потом и правит. slots — языки, на которых уже
 * набран черновик: его поля остаются на них, на каком бы языке ни был экран (read-16 live-browser-3). stored — the
 * text of the record this one goes over, when it is another (a merge): what only that one has is taken away, or the
 * stored value would come back (toProposal keeps what a draft does not name). */
export function fromPayload(
  p: Record<string, unknown>,
  t: Template | undefined,
  target: "atom" | "entity",
  lang: string = i18n.language,
  slots: Draft["slots"] = {},
  stored?: Record<string, unknown>,
): Draft {
  const s = (x: unknown) => pickText(x as LangString | null | undefined, lang);
  const typed = (x: unknown, slot?: Lang) =>
    slot && x && typeof x === "object" ? ((x as Partial<Record<Lang, string>>)[slot] ?? "") : s(x);
  const d = emptyDraft(String(p.kind ?? p.entity_class ?? "note"), target);
  const { body } = oneText(p);
  d.label = typed(p.label, slots.label);
  d.summary = typed(p.summary_plain, slots.summary_plain);
  d.body = typed(body, slots.body);
  if (ownDescription(p)) d.decided = typed(p.description, slots.description);
  d.whole = true;
  const shown = (x: unknown) => slotOf(x as LangString | null | undefined, lang) ?? undefined;
  d.slots = Object.fromEntries(
    (
      [
        ["label", slots.label ?? shown(p.label)],
        ["summary_plain", slots.summary_plain ?? shown(p.summary_plain)],
        ["body", slots.body ?? shown(body)],
        ["description", ownDescription(p) ? (slots.description ?? shown(p.description)) : undefined],
      ] as const
    ).filter(([, v]) => v),
  ) as Draft["slots"];
  const { label: titled, summary_plain: gist } = d.slots ?? {};
  if (titled && titled === gist && d.summary.trim() && sameText(d.summary, d.label)) d.echo = d.summary;
  for (const f of fieldsOf(t)) {
    if (f.path.startsWith("content.values")) {
      const vals = ((p.content as { values?: Quantity[] } | undefined)?.values ?? []) as Quantity[];
      const want = f.property ?? propIn(f.path);
      const v = want ? vals.find((x) => x.property === want) : vals[0];
      if (v) d.values[f.key] = v;
    } else if (f.path.startsWith("qualifiers")) {
      const q = ((p.qualifiers ?? []) as { property: string; value_text?: string }[]).find(
        (x) => x.property === propOf(f),
      );
      if (q) d.values[f.key] = q.value_text ?? "";
    } else if (f.type === "period") {
      d.values[f.key] = { from: p.valid_from as string | undefined, to: p.valid_to as string | undefined };
    } else if (p[f.path] != null) d.values[f.key] = p[f.path] as FieldValue;
  }
  const known = new Set((t?.form ?? []).filter((f) => f.path.startsWith("qualifiers")).map(propOf));
  const own = ((p.qualifiers ?? []) as Qualifier[]).filter((q) => !known.has(q.property));
  const alone = (q: Qualifier) => own.filter((x) => x.property === q.property).length === 1;
  d.extra = own.map((q) => ({
    property: q.property,
    label: s(q.label) || q.property,
    value: q.value_text ?? "",
    ...(q.value_text && alone(q) ? {} : { was: q }),
  }));
  d.sources = ((p.sources ?? []) as DraftSource[]).map((x) => ({ ...x, selectors: x.selectors ?? [] }));
  d.basis = p.basis as Draft["basis"];
  if (stored) {
    // the joined text is the whole text in every language: the stored «Решили» is not added to it
    const apart = ownDescription(p) && hasText(p.description as LangString | null | undefined);
    if (ownDescription(stored) && !apart)
      d.joined = {
        said: [],
        was: [(stored.description ?? {}) as LangString],
        texts: (body ?? {}) as LangString,
      };
    const was = fromPayload(stored, t, target, lang, slots);
    for (const key of Object.keys(was.values)) if (!(key in d.values)) d.values[key] = null;
    const there = new Set(own.map((q) => q.property));
    d.removed = was.extra.map((x) => x.property).filter((x) => !there.has(x));
    if (p.bib && !(same(p.bib, stored.bib) && same(p.bib_en, stored.bib_en)))
      d.card = { bib: p.bib as Bib, en: (p.bib_en as Bib | null | undefined) ?? {} };
  }
  return d;
}
