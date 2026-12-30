// What the tokens of a quick-capture text stand for (tokens.ts): shared by the capture field (QuickWrite) and the
// drafts list, which sends a draft without opening it.
import type { QueryClient } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { dup } from "../../api/queries/duplicates";
import type { MarkState } from "./CaptureHighlight";
import { KIND_PAGE } from "./mentionKind";
import type { QuickDraft } from "./quickDrafts";
import { poolSpelling } from "./tagPool";
import { bracketLabel, hashtagsOf, parseTokens, type Token } from "./tokens";

export type Picked = NonNullable<QuickDraft["picked"]>[number];
export type Hit = { ref: string; label?: string | null };

export const sameLabel = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

export const pickedFor = (picked: readonly Picked[] | undefined, t: Token) =>
  t.trigger === "tag"
    ? undefined
    : picked?.find((p) => p.trigger === t.trigger && sameLabel(bracketLabel(p.label), t.value));

const named = (hits: readonly Hit[], name: string) =>
  hits.find((h) => sameLabel(bracketLabel(h.label ?? ""), name));

/** The page of the mention kind is full and lacks this name. An older record may have it: the service is asked
 * (duplicates/candidates) before the name counts as missing. */
export const beyondPage = (ofKind: readonly Hit[], name: string) =>
  ofKind.length >= KIND_PAGE && name.length > 1 && !named(ofKind, name);

/** What a token stands for: a tag, the record it names (found), no such record (missing), or not known yet. */
export function resolveToken(
  t: Token,
  picked: readonly Picked[] | undefined,
  mentionHits: (label: string) => readonly Hit[] | undefined,
  linkHits: (label: string) => readonly Hit[] | undefined,
): { state: MarkState; ref?: string } {
  if (t.trigger === "tag") return { state: "tag" };
  const cached = pickedFor(picked, t);
  if (cached) return { state: t.trigger, ref: cached.ref };
  const hits = t.trigger === "mention" ? mentionHits(t.value) : linkHits(t.value);
  if (!hits) return { state: "pending" };
  const hit = named(hits, t.value);
  return hit ? { state: t.trigger, ref: hit.ref } : { state: "missing" };
}

/** At save: every token resolved against fresh lists (a link label the list has not looked up yet is fetched). */
export async function resolveDraft(d: QuickDraft, markKind: string, qc: QueryClient) {
  const all = d.privateRemoved ? [] : parseTokens(d.text);
  // A failed lookup must leave the names unresolved for the next delivery attempt.
  const mentions = all.some((tk) => tk.trigger === "mention" && !pickedFor(d.picked, tk));
  const kindList = mentions ? await qc.fetchQuery({ ...q.ofKind(markKind), networkMode: "always" }) : [];
  const older = new Map<string, readonly Hit[]>();
  for (const tk of all) {
    if (tk.trigger !== "mention" || pickedFor(d.picked, tk) || !beyondPage(kindList, tk.value)) continue;
    const name = tk.value.toLocaleLowerCase();
    if (older.has(name)) continue;
    const { items } = await qc.fetchQuery({ ...dup.candidates(markKind, name), networkMode: "always" });
    older.set(name, items);
  }
  const mentionHits = (label: string) => older.get(label.toLocaleLowerCase()) ?? kindList;
  const lookups = new Map<string, readonly Hit[]>();
  for (const tk of all) {
    if (tk.trigger !== "link" || pickedFor(d.picked, tk)) continue;
    const label = tk.value.toLocaleLowerCase();
    if (lookups.has(label)) continue;
    const hits = await qc.fetchQuery({ ...q.pick("atom", tk.value), networkMode: "always" });
    lookups.set(label, hits.items);
  }
  // the same reading of #tags as the service's for a delivered draft (hashtagsOf, amemo/drafts.py), each in the
  // spelling the pool already has (poolSpelling): typing #work beside #Work never makes a twin
  const tags = d.privateRemoved ? [] : await poolSpelling(qc, hashtagsOf(d.text), true);
  const about: string[] = [];
  const links: string[] = [];
  for (const tk of all) {
    const r = resolveToken(tk, d.picked, mentionHits, (label) => lookups.get(label.toLocaleLowerCase()));
    if (r.state === "mention" && r.ref && !about.includes(r.ref)) about.push(r.ref);
    if (r.state === "link" && r.ref && !links.includes(r.ref)) links.push(r.ref);
  }
  return { tags, about, links };
}
