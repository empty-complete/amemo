// What stands in the list of a talk, and where. Pure: it is made of what the service gives and of the questions on
// their way, so every rule of the list has a quick test.
import type { components } from "../../api/schema";
import { WIKI, wikiParts, wikiRef } from "../../ui/textMarks";
import { atomRef } from "../record/ref";
import type { Sent } from "./sent";

type S = components["schemas"];
export type Turn = S["ChatTurn"];
export type Question = S["ChatQuestion"];
export type Offer = S["ChatOffer"];
export type Job = S["DialogueHistory"]["items"][number];
export type Source = Turn["sources"][number];

export type Row = { id: string; at: string } & (
  | { kind: "turn"; turn: Turn }
  | { kind: "asked"; asked: Question }
  | { kind: "sent"; sent: Sent }
  | { kind: "job"; job: Job }
);

const time = (at: string) => Date.parse(at) || 0;

/** Exchanges, questions without an answer, jobs and what is on its way: one list, by time. An answer wins over its
 * question, and a question asked once more stands where it is now, not where it failed. The one he works on stands
 * last, whatever began after it: his words grow under it. */
export function rowsOf(
  turns: readonly Turn[],
  unanswered: readonly Question[],
  jobs: readonly Job[],
  sent: readonly Sent[],
): Row[] {
  const answered = new Set(turns.map((turn) => turn.id));
  const going = new Set(sent.filter((q) => q.state === "sending").map((q) => q.id));
  const asked = unanswered.filter((q) => !answered.has(q.id) && (q.state === "working" || !going.has(q.id)));
  const told = new Set([...answered, ...asked.map((q) => q.id)]);
  const known: Row[] = [
    ...turns.map((turn): Row => ({ kind: "turn", id: turn.id, at: turn.created_at, turn })),
    ...asked.map((q): Row => ({ kind: "asked", id: q.id, at: q.created_at, asked: q })),
    // a job of an older service has no time: the first of the list, as it came before the times
    ...jobs.map((job): Row => ({ kind: "job", id: job.job.id, at: job.created_at ?? "", job })),
  ];
  const works = (row: Row) => Number(row.kind === "asked" && row.asked.state === "working");
  return [
    ...known.sort((a, b) => works(a) - works(b) || time(a.at) - time(b.at)),
    ...sent.filter((q) => !told.has(q.id)).map((q): Row => ({ kind: "sent", id: q.id, at: q.at, sent: q })),
  ];
}

/** The kind of work each wish turns into. */
const WORK: Partial<Record<NonNullable<Offer>["how"], string>> = {
  check: "deep_revision",
  research: "research",
  literature: "research",
  kinds: "ontology",
};
/** Wishes whose work stands below them, and that work: neither is told twice. */
export function begunOf(rows: readonly Row[]): Set<string> {
  const out = new Set<string>();
  rows.forEach((row, i) => {
    const work = row.kind === "turn" && row.turn.offer && WORK[row.turn.offer.how];
    if (!work) return;
    const below = rows.slice(i + 1);
    const job = below.find((r) => r.kind === "job" && r.job.job.intent === work && !out.has(r.id));
    if (!job) return;
    out.add(row.id);
    // with another exchange between them the work says itself what it is
    if (below[0] === job) out.add(job.id);
  });
  return out;
}

const dayOf = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** Before which rows a day stands: where the date is another one than above. */
export function daysOf(rows: readonly Row[]): Set<string> {
  let was = "";
  const out = new Set<string>();
  for (const row of rows) {
    const day = dayOf(row.at);
    if (day && day !== was) {
      out.add(row.id);
      was = day;
    }
  }
  return out;
}

/** 0 — today, 1 — yesterday, more — a date is said. */
export function daysAgo(at: string, now = Date.now()) {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((start(new Date(now)) - start(new Date(at))) / 86_400_000);
}

export type Theme = { name: string; id: string; rows: string[] };
const words = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 60);

/** The parts of a talk: rows in a row with one theme. A row without a theme (a question without an answer, a job)
 * belongs to the part before it; only the first one of a talk may name its part by its own words. */
export function themesOf(rows: readonly Row[], say = questionOf): Theme[] {
  const out: Theme[] = [];
  for (const row of rows) {
    const last = out.at(-1);
    const theme = row.kind === "turn" ? row.turn.theme?.trim() : "";
    if (last && (!theme || theme === last.name)) last.rows.push(row.id);
    else out.push({ name: theme || words(say(row)), id: row.id, rows: [row.id] });
  }
  return out;
}

export function questionOf(row: Row): string {
  if (row.kind === "turn") return row.turn.question;
  if (row.kind === "asked") return row.asked.question;
  return row.kind === "sent" ? row.sent.text : row.job.message;
}

const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;
const NUMBER =
  /([\p{L}\p{N}][\p{L}\p{N}-]*)?([*_»")]*[.,;:!?]?)[ \u00a0]*\[(\d{1,2})(?:,\s*\d{1,2})*\](?![(\]])/gu;

/** A record is named by a link on words. A number the model still wrote becomes the link of the word before it; one
 * after a link says nothing new and goes. */
export function tied(text: string, sources: readonly Source[]): string {
  if (!sources.length) return text;
  const parts = text.split(CODE);
  return parts
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(NUMBER, (all: string, word = "", end = "", n = "", at = 0) => {
            const source = sources[Number(n) - 1];
            if (!source) return all;
            if (!word) return end;
            const row = part.slice(part.lastIndexOf("\n", at) + 1, at + 1).trimStart();
            return `[[${source.ref}${row.startsWith("|") ? "\\|" : "|"}${word}]]${end}`;
          }),
    )
    .join("");
}

const refsIn = (text: string) =>
  [...text.matchAll(WIKI)].flatMap((m) => {
    const ref = wikiRef(wikiParts(m[1] ?? "").to);
    return ref ? [atomRef(ref)] : [];
  });

/** The records he read that no word of the text leads to, each once; all — there is no link in the text at all. */
export function restOf(text: string, sources: readonly Source[]): { rest: Source[]; all: boolean } {
  const named = new Set(refsIn(text));
  const rest = [
    ...new Map(sources.filter((s) => !named.has(atomRef(s.ref))).map((s) => [atomRef(s.ref), s])).values(),
  ];
  return { rest, all: named.size === 0 };
}

/** The words alone, for the clipboard: an address of a record means nothing outside of amemo. */
export const spoken = (text: string) => text.replace(WIKI, (_all, inside: string) => wikiParts(inside).words);

/** How many pages of the files of a question were read; null — all of them, or there are none. */
export function pagesOf(files: Turn["files"]) {
  const read = files?.reduce((n, file) => n + (file.read ?? 0), 0) ?? 0;
  const total = files?.reduce((n, file) => n + (file.total ?? 0), 0) ?? 0;
  const file = files?.length === 1 ? files[0] : undefined;
  return read < total ? { read, total, name: file?.missing ? undefined : file?.name } : null;
}

/** A list, a table or more than two parts take the whole width at once: a growing answer never becomes wider. */
export const wide = (text: string) =>
  /^\s*(?:[-*+]|\d+[.)]|\|)\s?/m.test(text) || text.trim().split(/\n\s*\n/).length > 2;

/** Where the question of the last exchange stands in the view: in the middle, a long one higher, so that he is seen
 * under it. */
export const spotOf = (view: number, question: number) =>
  Math.max(20, Math.min(Math.round(view / 2), view - question - 88));

/** The step of the dashes of the map: 16, closer when there are many. */
export const stepOf = (view: number, themes: number) => Math.max(7, Math.min(16, (view - 32) / themes));

/** The line of a text a cut ends at: the last one that lies whole above the limit. */
export function cutAt(lines: readonly number[], limit: number) {
  return lines.reduce((at, bottom) => (bottom <= limit ? Math.max(at, bottom) : at), 0) || limit;
}
