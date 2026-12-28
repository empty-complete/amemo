// The pieces a text is joined from (useJoin.ts), as they are drawn: the service cuts a text by its lines, so a piece may
// begin inside a table or deep in a list. Nothing here draws.
import type { VersionMergePreview, VersionPlace } from "../../api/queries/versions";
import { type Lang, type LangString, slotOf } from "../../ui/lang";

/** The fields that are read as one text. */
const TEXTS = ["body", "description"] as const;
const UNDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const headsTable = (line = "", under = "") => line.includes("|") && under.includes("-") && UNDER.test(under);

export interface Laid {
  field: (typeof TEXTS)[number];
  slot: string;
  /** The language one reads. */
  here: boolean;
  /** place: a place to choose, or a piece one side alone changed; head: the head of the table the piece goes on in. */
  pieces: { text: string; place?: VersionPlace; head: string }[];
}

/** The head of the table a text ends in, nothing when it ends otherwise. */
function openTable(text: string): string {
  if (/\n[^\S\n]*\n\s*$/.test(`${text}\n`)) return "";
  const lines = text.trimEnd().split("\n");
  let from = lines.length;
  while (from > 0 && lines[from - 1]?.includes("|")) from--;
  const [head, under] = lines.slice(from);
  return headsTable(head, under) ? `${head}\n${under}\n` : "";
}

/** One piece as a text of its own; of a row that is not there only the head of its table stands. */
export function fragment(text: string, head: string): string {
  if (!text.trim()) return head;
  const lines = text.replace(/^(?:[^\S\n]*\n)+/, "").split("\n");
  const [first = "", second] = lines;
  if (head && first.includes("|") && !headsTable(first, second)) return head + lines.join("\n");
  const deep = /^[^\S\n]*/.exec(first)?.[0].length ?? 0;
  return deep > 3 ? lines.map((x) => x.slice(Math.min(deep, x.search(/\S|$/)))).join("\n") : lines.join("\n");
}

/** The texts of the joined record in their order; one in another language stands here only when it has a piece. */
export function laidOut(p: VersionMergePreview, lang: string): Laid[] {
  const places = new Map([...p.places, ...(p.taken ?? [])].map((x) => [x.id, x]));
  return TEXTS.flatMap((field) => {
    const says = (p.result.payload[field] ?? {}) as LangString;
    const laid = Object.keys(p.texts ?? {}).flatMap((key) =>
      key.startsWith(`${field}.`) ? [key.slice(field.length + 1)] : [],
    );
    const here = slotOf(says, lang) ?? laid[0];
    return [...new Set([...Object.keys(says), ...laid])].flatMap((slot): Laid[] => {
      const parts = p.texts?.[`${field}.${slot}`] ?? [];
      const asks = parts.some((x) => x.id);
      if (slot !== here && !asks) return [];
      let before = "";
      const all: typeof parts = asks ? parts : [{ text: says[slot as Lang] ?? "" }];
      const pieces = all.map((x) => {
        const place = x.id ? places.get(x.id) : undefined;
        const text = x.text ?? place?.mine ?? place?.other ?? "";
        const head = openTable(before);
        before = before ? `${before}\n${text}` : text;
        return { text, place, head };
      });
      return [{ field, slot, here: slot === here, pieces }];
    });
  });
}
