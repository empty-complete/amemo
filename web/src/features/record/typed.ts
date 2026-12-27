// The text typed over the record of a page and not in it yet (write/session.ts): whether the page shows it in the place
// of the stored one, what is said of it, and the record with that text in it. The page and the versions read it here.
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { type LangString, pickText } from "../../ui/lang";
import { useRecordTeam } from "../team/RecordSync";
import { readRecord } from "../write/afterOwnSaves";
import { draftMark, dropDraft, editKeyOf, loadDraft, useDraft } from "../write/drafts";
import { type Draft, type DraftSource, saysNothingNew, type Template } from "../write/proposal";
import { asRead, authorOf, differs, settle, standing, typedOver, type Waits } from "../write/session";
import { packetOf, usePending, wayOf } from "../write/submitQueue";

type View = components["schemas"]["RecordView"];
type LinkView = { direction: string; rel: string; other: { ref: string } };

/** How long «Записать» waits for the text another wrote meanwhile; after it the text goes as it is. */
export const CATCH_UP_MS = 5000;
/** How long a text on its way needs no word, and one whose packet is lost waits for the record to be read once more. */
const SOON_MS = 2000;
/** The person may not write there any more. */
const CLOSED = ["reader", "revoked", "detached"];

/** What comes first: the end of the work, or `late` when the time is over. */
export async function within<T, L>(work: Promise<T>, ms: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<L>((done) => {
    timer = setTimeout(() => done(late), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** The record has a link to this one, or names it in «О чём»: such a record gets no link of its own. */
const linksTo = (links: readonly LinkView[], record: View) => (ref: string, rel?: string) =>
  links.some((l) => l.direction === "out" && l.other.ref === ref && (!rel || l.rel === rel)) ||
  (!rel && !!record.about?.some((a) => a.ref === ref));

/** The window was closed before the answer to a save, or others wrote the shared text since: the record says all the
 * draft does, and there is nothing to compare. Any doubt (no answer, a link not there): the draft stays. */
export async function dropSaid(qc: QueryClient, key: string, now: View, forms: Template[] | undefined) {
  settle(key, now);
  const mark = draftMark(key);
  const kept = loadDraft(key);
  const left = kept && asRead(kept);
  const form = forms?.find((x) => x.code === left?.kind);
  if (!left?.revision || left.revision === now.revision || !form) return;
  const from = left.revision;
  const ask = { retry: false, networkMode: "always" } as const;
  const compare = async () => {
    const [was, known] = await Promise.all([
      qc.fetchQuery({ ...q.recordAt(now.ref, from), ...ask }),
      qc.fetchQuery({ ...q.links(now.ref), ...ask }),
    ]);
    return saysNothingNew(left, form, was.payload as never, now.payload as never, linksTo(known, now));
  };
  const said = await within(
    compare().catch(() => false),
    CATCH_UP_MS,
    false,
  );
  if (said) dropDraft(key, mark);
}

/** True once it has lasted longer than one waits without a word. */
function useSlow(on: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setSlow(true), SOON_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [on]);
  return slow;
}

export interface Typed {
  /** The place of this person's text over the record; null until both are known. */
  key: string | null;
  draft: Draft | null;
  /** The text as it lies there now: a newer one is not touched (drafts.draftMark). */
  mark: string | null;
  /** The page shows it in the place of the stored text. */
  shown: boolean;
  /** What its line says; null: nothing needs a word. */
  waits: Waits | null;
  /** The person may write the record now. */
  can: boolean;
}

/** The text that waits over a record. writing: its editor is open, which holds the text itself. */
export function useTyped(saved: View | undefined, writing = false): Typed {
  const qc = useQueryClient();
  const session = useQuery(q.session());
  const ref = saved?.ref ?? "";
  const team = useRecordTeam(ref, saved?.crystal?.id);
  const who = session.data;
  const can = !!who?.can_write && who.agent.startsWith("person:") && !team.change;
  const key = saved && who ? editKeyOf(ref, authorOf(who) || null) : null;
  const { draft: left, mark } = useDraft(writing ? null : key);
  // on a page of a server nobody knows whose a text of 0.1.0a19 is: only one who may write here sees it
  const draft = left && (left.session || can || !who?.role) ? left : null;
  const forms = useQuery({ ...q.templates("atom", saved?.crystal?.id), enabled: !!draft });
  const links = useQuery({ ...q.links(ref), enabled: !!draft });
  usePending(); // each step of a text on its way is told with the queue
  const way = wayOf(ref.replace(/^(atm|ent):/, ""));
  const slow = useSlow(way === "going");

  const state = draft?.session?.state;
  const moved = !!draft?.revision && draft.revision !== saved?.revision;
  // the window was closed within the time to undo: whether the packet went out is not known
  const lost = state === "ended" && !way;
  const known = !!draft && !forms.isPending && !links.isPending;
  const says = useMemo(() => {
    if (!known || !draft || !saved || moved) return true;
    const formOf = (kind: string) => forms.data?.find((x) => x.code === kind);
    return differs(draft, saved.payload as never, formOf, linksTo(links.data ?? [], saved));
  }, [known, draft, saved, moved, forms.data, links.data]);

  // no false line: over another revision, or lost on its way, the record may say it all by now, and is asked first
  const stamp = `${mark}@${saved?.revision}`;
  const [asked, setAsked] = useState("");
  const asks = known && (moved || lost) && !way && state !== "written" && state !== "shared";
  const open = asks && asked !== stamp;
  useEffect(() => {
    if (!open || !key || !saved) return;
    let here = true;
    const again = lost && !moved;
    const ask = async () => {
      const now = again ? await readRecord(qc, ref).catch(() => saved) : saved;
      await dropSaid(qc, key, now, forms.data);
      if (here) setAsked(stamp);
    };
    const timer = setTimeout(() => void ask(), again ? SOON_MS : 0);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [open, key, saved, lost, moved, stamp, qc, ref, forms.data]);
  useEffect(() => {
    if (!key || !saved || !draft) return;
    if (state === "written") settle(key, saved);
    // typed, and typed back
    else if (!says && !way && state !== "shared") dropDraft(key, mark);
  }, [key, saved, draft, state, says, way, mark]);

  if (!draft || !saved) return { key, draft: null, mark, shown: false, waits: null, can };
  const closed = !who?.can_write || CLOSED.includes(team.change ?? "");
  const news = known && says && !open;
  return { key, draft, mark, can, ...standing(draft, saved, { way, slow, news, closed }) };
}

/** The sources of a typed text in the shape of the record's: one that is stored keeps what its check said. */
function sourcesOf(typed: DraftSource[], stored: View["sources"]): View["sources"] {
  const bare = (object: string) => object.replace(/^obj:/, "");
  return typed.map((x) => {
    const same = stored.find(
      (s) =>
        bare(s.object) === bare(x.object) &&
        s.object_version === x.object_version &&
        (s.quote ?? "") === (x.quote ?? ""),
    );
    return same ?? ({ ...x, object: bare(x.object), verdict: null } as unknown as View["sources"][number]);
  });
}

const refsIn = (about: unknown): string[] =>
  (Array.isArray(about) ? about : []).flatMap((x: unknown) =>
    typeof x === "string" ? [x] : ((x as { ref?: string } | null)?.ref ?? []),
  );

/** The record with the text that is newer than it: the packet on its way, else what was typed. null: there is none.
 * The status, the author and the number stay those of the stored one. */
export function useOverlay(saved: View, { draft, shown }: Typed): View | null {
  const qc = useQueryClient();
  usePending();
  const packet = packetOf(saved.ref.replace(/^(atm|ent):/, ""));
  const forms = useQuery({ ...q.templates("atom", saved.crystal?.id), enabled: !!draft });
  const links = useQuery({ ...q.links(saved.ref), enabled: !!draft });
  const over = useMemo(() => {
    const text = draft && shown ? (asRead(draft) ?? draft) : null;
    const formOf = (kind: string) => forms.data?.find((x) => x.code === kind);
    const payload = packet?.payload ?? (text && typedOver(text, saved.payload, formOf));
    if (!payload) return null;
    return { payload, sources: text ? sourcesOf(text.sources, saved.sources) : saved.sources };
  }, [draft, shown, packet, forms.data, saved]);

  const refs = useMemo(() => refsIn(over?.payload.about), [over]);
  const names = useMemo(() => {
    const all = [...(links.data ?? []).map((l) => l.other), ...(saved.about ?? [])];
    return new Map(all.map((x) => [x.ref, x]));
  }, [links.data, saved.about]);
  const unknown = refs.filter((ref) => !names.has(ref));
  const asked = useQuery({
    queryKey: ["typed-about", unknown],
    enabled: unknown.length > 0,
    queryFn: () =>
      Promise.all(
        unknown.map(async (ref) => {
          const { payload } = await qc.fetchQuery(q.record(ref));
          return { ref, label: pickText((payload as { label?: LangString }).label) || ref };
        }),
      ),
  });
  return useMemo(() => {
    if (!over) return null;
    const { sources } = over;
    const payload = over.payload as View["payload"];
    const was = refsIn((saved.payload as { about?: unknown }).about);
    if (JSON.stringify(refs) === JSON.stringify(was)) return { ...saved, payload, sources };
    const found = new Map(asked.data?.map((x) => [x.ref, x]));
    const about = refs.map((ref) => names.get(ref) ?? found.get(ref) ?? { ref, label: ref });
    return { ...saved, payload, sources, about, ancestors: refs[0] === was[0] ? saved.ancestors : [] };
  }, [over, refs, names, asked.data, saved]);
}
