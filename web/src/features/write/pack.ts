// The text of a record as it goes out: its #tags in the spelling the pool has, its [[names]] as links. The editor packs
// what stands in it, and land.ts a text whose editor is gone.
import type { QueryClient } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { i18n } from "../../app/i18n";
import { type LangString, pickText } from "../../ui/lang";
import { namedLinks, wikiTitles } from "../../ui/textMarks";
import { pastedField } from "./pasted";
import {
  type Draft,
  type LinkProposal,
  storedBodies,
  type Template,
  toProposal,
  typedSlots,
  wikiKey,
} from "./proposal";
import { publicText } from "./quickDrafts";
import { poolSpelling } from "./tagPool";
import { bodyTags } from "./tokens";

/** References in an «About» value: plain refs or {ref} objects. */
const refsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((v) => (typeof v === "string" ? v : (v as { ref?: unknown } | null)?.ref))
        .filter((r): r is string => typeof r === "string")
    : [];

/** #tags of the stored body (every language slot), in small letters: only tags new to it join the field at save, so a
 * record saved untouched stays as it was and a tag removed from the field does not come back from old text. */
export const storedTags = (base: Record<string, unknown> | undefined) =>
  new Set(
    storedBodies(base)
      .flatMap(bodyTags)
      .map((x) => x.toLowerCase()),
  );

/** The tags of the field and the #tags newly written in the text; one the field has, case aside, is there once. */
export function tagsOf(now: Draft, stored: ReadonlySet<string>): string[] {
  const field = (now.values.tags as string[] | undefined) ?? [];
  const inField = new Set(field.map((x) => x.toLowerCase()));
  const added = bodyTags(now.body).filter(
    (x) => !stored.has(x.toLowerCase()) && !inField.has(x.toLowerCase()),
  );
  return [...field, ...added];
}

export interface Around {
  forms: Template[] | undefined;
  recordId?: string | null;
  /** The record the text began from, and the #tags its body had. */
  base?: Record<string, unknown>;
  stored: ReadonlySet<string>;
  /** Names of records that are known: ref → name. */
  labels: Record<string, string>;
  extraLinks?: LinkProposal[];
  folder?: string;
}

/** What is typed while the names and the tags are asked is not lost: the lookups run again on the newer draft (answers
 * are cached by then). */
export async function pack(qc: QueryClient, first: Draft, newest: () => Draft, around: Around) {
  const { forms, recordId, base, stored, labels, extraLinks, folder } = around;
  /** [[подписи]] текста без известной ссылки — по точному названию записи или объекта в базе (как в Obsidian). */
  const named = async (body: string, picked?: Record<string, string>) => {
    const out = { ...labels };
    const have = new Set([...Object.values(out).map((l) => l.toLowerCase()), ...Object.keys(picked ?? {})]);
    for (const to of new Set(namedLinks(body)))
      for (const label of wikiTitles(to)) {
        if (have.has(label.toLowerCase())) break;
        // without a network the service of this computer answers all the same
        const ask = { ...q.pick("atom", label), networkMode: "always" } as const;
        const items = (await qc.fetchQuery(ask).catch(() => ({ items: [] }))).items ?? [];
        const hit = items.find((h) => (h.label ?? "").trim().toLowerCase() === label.toLowerCase());
        if (!hit) continue;
        if (hit.ref !== recordId) out[hit.ref] = hit.label ?? label;
        break;
      }
    return out;
  };
  let known = labels;
  let tags: string[] | undefined;
  let draft = first;
  for (let round = 0; round < 5; round++) {
    const now: Draft = draft;
    const typedTags = tagsOf(now, stored);
    [known, tags] = await Promise.all([
      named(now.body, now.wiki),
      typedTags.length ? poolSpelling(qc, typedTags).catch(() => typedTags) : undefined,
    ]);
    if (newest() === now || round === 4) break;
    draft = newest();
  }
  if (tags) draft = { ...draft, values: { ...draft.values, tags } };
  // the record picked for this [[label]] first (Draft.wiki), then the known labels and the lookup by name
  const picked = draft.wiki ?? {};
  const resolve = (to: string) => {
    const refs = wikiTitles(to).map((title) => {
      const key = wikiKey(title);
      return picked[key] ?? Object.entries(known).find(([, l]) => wikiKey(l) === key)?.[0];
    });
    return refs.find(Boolean);
  };
  const form = forms?.find((x) => x.code === draft.kind);
  const { proposal, links } = toProposal(draft, form, { recordId, base, resolve });
  const about = (draft.values.about as string[]) ?? [];
  // a [[…]] target already named in «About» (picked via @) is not linked a second time with see_also
  const inAbout = new Set([...about, ...refsOf((proposal.payload as { about?: unknown }).about)]);
  const sent = [...links, ...(extraLinks ?? [])].filter((l) => !(l.rel === "see_also" && inAbout.has(l.dst)));
  const meta = {
    label: draft.label,
    what: (pickText(form?.label, i18n.language) || draft.kind).toLowerCase(),
    kind: draft.kind,
    about,
    family: form?.family === "source" ? ("source" as const) : ("work" as const),
    folder,
  };
  return { draft, tags, form, proposal, sent, meta };
}

/** The places of the pasted pieces in the text of the record as it goes to the service. */
export function pastedIn(payload: Record<string, unknown>, d: Draft) {
  const slot = typedSlots(d)?.body;
  const text = slot && (payload.body as LangString | undefined)?.[slot];
  return text ? pastedField(publicText(text), d.pasted) : {};
}
