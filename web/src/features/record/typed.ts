// The text typed over the record of a page and not in it yet (write/session.ts): whether the page shows it in the place
// of the stored one, what is said of it, and the record with that text in it. The page and the versions read it here.
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useAuthNeeded } from "../../api/auth";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { type LangString, pickText } from "../../ui/lang";
import { useOnline } from "../../ui/useOnline";
import { useRecordTeam } from "../team/RecordSync";
import { linkState, writeGate } from "../team/state";
import { readRecord } from "../write/afterOwnSaves";
import { cameOf, withAsked } from "../write/asked";
import {
  authorOf,
  draftMark,
  dropDraft,
  editKeyOf,
  loadDraft,
  onTexts,
  saveDraft,
  useDraft,
  useInWindow,
} from "../write/drafts";
import { HAND, livingHands } from "../write/hands";
import { CATCH_UP_MS } from "../write/land";
import { type Draft, type DraftSource, saysNothingNew, type Template } from "../write/proposal";
import { rests } from "../write/rest";
import {
  type Around,
  asRead,
  differs,
  keyOf,
  type Lost,
  lostBy,
  type Session,
  settle,
  standing,
  typedOver,
  type Waits,
} from "../write/session";
import { packetOf, usePending, wayOf } from "../write/submitQueue";
import { within } from "../write/within";
import { useSince } from "./since";

type View = components["schemas"]["RecordView"];
type LinkView = { direction: string; rel: string; other: { ref: string } };

/** How long a text on its way needs no word, and one whose packet is lost waits for the record to be read once more. */
const SOON_MS = 2000;
/** How often it is asked whether the window that types the text is still there. */
const LOOK_MS = 5000;
/** Why nothing is written over a record any more. One of a crystal of others that is put away or joined there is gone
 * for this person: here it cannot be brought back. */
export function lostRight(
  saved: Pick<View, "away_at" | "merge">,
  { gate, may, shared }: { gate: string | null | undefined; may: boolean; shared: boolean },
): Lost | null {
  return lostBy(gate, may) ?? (shared && (saved.away_at || saved.merge?.into) ? "record_closed" : null);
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
  // one that went out has told that a field stays without its record: that field waits no more
  const { session: s } = left;
  const text = s?.sent && s.sent.key === keyOf(s) ? { ...left, asked: undefined } : left;
  const ask = { retry: false, networkMode: "always" } as const;
  const compare = async () => {
    const [was, known] = await Promise.all([
      qc.fetchQuery({ ...q.recordAt(now.ref, from), ...ask }),
      qc.fetchQuery({ ...q.links(now.ref), ...ask }),
    ]);
    return saysNothingNew(text, form, was.payload as never, now.payload as never, linksTo(known, now));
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

/** The text is typed somewhere now: on a tab of amemo behind this one, or in another window. Until that is known it is,
 * and no line is false. */
function useLives(key: string | null, s: Session | undefined): boolean {
  const [living, setLiving] = useState<(text: Session) => boolean>(() => () => true);
  const asks = !!s && s.hand !== HAND && (s.state === "typing" || s.state === "ended");
  useEffect(() => {
    if (!asks) return;
    let here = true;
    const look = async () => {
      const lives = await livingHands();
      if (here) setLiving(() => lives);
    };
    void look();
    const timer = setInterval(() => void look(), LOOK_MS);
    return () => {
      here = false;
      clearInterval(timer);
    };
  }, [asks]);
  return asks ? living(s) : s?.state === "typing" && !!key && rests(key);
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
  /** The person may write the record: now, or once its server is there again. */
  can: boolean;
  /** Others see the crystal, or it is not known yet; its name, when they do. */
  seen: boolean;
  name?: string;
  /** A page of a server. */
  server: boolean;
  /** Why the person may not write there any more. */
  lost: Lost | null;
  /** Who else has written the record since the text was begun; mine: only the person themselves has. */
  since: string[];
  mine: boolean;
  /** A deed of the person has put another text in its place here (write/underDeed.ts). */
  replaced?: boolean;
}

/** The text that waits over a record. writing: its editor is open, which holds the text itself; over: the revision that
 * one was begun from. told: the server took the right away a moment ago, and the state of the crystal does not say so
 * yet. */
export function useTyped(
  saved: View | undefined,
  writing = false,
  { told = null, over }: { told?: Lost | null; over?: number } = {},
): Typed {
  const qc = useQueryClient();
  const session = useQuery(q.session());
  const ref = saved?.ref ?? "";
  const team = useRecordTeam(ref, saved?.crystal?.id);
  const who = session.data;
  const away = team.change === "needs_server";
  const can = !!who?.can_write && who.agent.startsWith("person:") && (!team.change || away);
  const server = !!who?.role;
  const crystals = useQuery(q.crystals());
  const seen = server || !!team.remote || !crystals.data;
  const name = server || team.remote ? saved?.crystal?.name : undefined;
  const key = saved && who ? editKeyOf(ref, authorOf(who) || null) : null;
  const { draft: left, mark } = useDraft(writing ? null : key);
  const full = useInWindow(key);
  // on a page of a server nobody knows whose a text of 0.1.0a19 is: only one who may write here sees it
  const draft = left && (left.session || can || !server) ? left : null;
  const forms = useQuery({ ...q.templates("atom", saved?.crystal?.id), enabled: !!draft });
  const links = useQuery({ ...q.links(ref), enabled: !!draft });
  usePending(); // each step of a text on its way is told with the queue
  const way = wayOf(ref.replace(/^(atm|ent):/, ""));
  const slow = useSlow(way === "going");

  const signin = useAuthNeeded();
  const online = useOnline();

  const state = draft?.session?.state;
  const lives = useLives(key, draft?.session);
  const moved = !!draft?.revision && draft.revision !== saved?.revision;
  // the window was closed within the time to undo: whether the packet went out is not known
  const lost = state === "ended" && !way && !lives && !draft?.session?.silent;
  const known = !!draft && !forms.isPending && !links.isPending;
  const says = useMemo(() => {
    if (!known || !draft || !saved || moved) return true;
    const formOf = (kind: string) => forms.data?.find((x) => x.code === kind);
    return differs(draft, saved.payload as never, formOf, linksTo(links.data ?? [], saved));
  }, [known, draft, saved, moved, forms.data, links.data]);

  // no false line: over another revision, or lost on its way, the record may say it all by now, and is asked first
  const stamp = `${mark}@${saved?.revision}`;
  const [asked, setAsked] = useState("");
  const waitsHere = !way && !lives && !draft?.session?.silent && state !== "written" && state !== "shared";
  useEffect(() => {
    if (!waitsHere || !key || !draft?.asked?.length || draft.session?.sent) return;
    const pending = draft.asked;
    const by = draft.session?.by ?? "";
    let active = true;
    const look = () => {
      if (!active || draftMark(key) !== mark) return;
      const waits = pending.filter((a) => cameOf(a.key, by)?.is !== "gone");
      if (waits.length !== pending.length) saveDraft(key, withAsked(draft, waits));
    };
    look();
    // Putting a text aside moves it between two keys in one step.
    const stop = onTexts(() => queueMicrotask(look));
    return () => {
      active = false;
      stop();
    };
  }, [waitsHere, key, draft, mark]);
  const asks = known && (moved || lost) && waitsHere;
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
    // typed, and typed back; what went out before without an answer may be in the record all the same
    else if (!says && !draft.session?.sent && waitsHere) dropDraft(key, mark);
  }, [key, saved, draft, state, says, waitsHere, mark]);

  const { since, mine } = useSince(saved, writing ? over : draft?.revision);
  const replaced = !!(writing && key ? loadDraft(key) : draft)?.session?.replaced;
  const shared = server || !!team.remote;
  const right = who && saved && lostRight(saved, { gate: team.change, may: who.can_write, shared });
  const lostNow = right || told || (draft?.session?.gone ? "record_closed" : null);
  const about = { key, mark, can: can && !lostNow, seen, name, server, since, mine, replaced, lost: lostNow };
  // the open editor holds the text itself, and the browser does not
  const alone = writing && full ? "full" : null;
  if (!draft || !saved) return { ...about, draft: null, shown: false, waits: alone };
  const closed = !who || !!lostNow;
  const news = known && says && !open;
  // the list of crystals may say it later than the answer to the save did
  const gone = away || !!draft.session?.silent?.away || (server && !online);
  const nobody: Around["lost"] = signin ? "signin" : gone ? "offline" : null;
  const around = { way, slow, news, closed, lives, lost: nobody, full };
  return { ...about, draft, ...standing(draft, saved, around) };
}

/** The text of a new record that has no record yet. writing: its editor is open, which holds the text itself. */
export function useFresh(key: string, crystal: string | null, writing = false): Typed {
  const { draft, mark } = useDraft(writing ? null : key);
  const full = useInWindow(key);
  const signin = useAuthNeeded();
  const online = useOnline();
  const who = useQuery(q.session()).data;
  const list = useQuery(q.crystals()).data?.crystals;
  usePending();
  const way = wayOf(key);
  const slow = useSlow(way === "going");
  const home = list?.find((c) => c.id === crystal);
  const server = !!who?.role;
  const seen = server || !!home?.remote || !list;
  const name = server || home?.remote ? home?.name : undefined;
  const gone = who ? lostBy(writeGate(home?.remote).create, who.can_write) : null;
  const about = { key, mark, can: !!who?.can_write, seen, name, server, since: [], mine: false, lost: gone };
  const alone = writing && full ? "full" : null;
  if (!draft) return { ...about, draft: null, shown: false, waits: alone };
  const away =
    !!draft.session?.silent?.away ||
    (server && !online) ||
    (!!home?.remote && linkState(home.remote) === "offline");
  const lost: Around["lost"] = signin ? "signin" : away ? "offline" : null;
  const around = { way, slow, news: true, closed: !!gone, lives: false, lost, full };
  return { ...about, draft, ...standing(draft, { revision: 0 }, around) };
}

/** A typed source in the shape of the record's: one that is stored keeps what its check said, and one whose words were
 * changed the name of its file (the draft knows only the id). */
export function sourceView(typed: DraftSource, stored: View["sources"]): View["sources"][number] {
  const bare = (object: string) => object.replace(/^obj:/, "");
  const files = stored.filter((s) => bare(s.object) === bare(typed.object));
  const same = files.find(
    (s) => s.object_version === typed.object_version && (s.quote ?? "") === (typed.quote ?? ""),
  );
  if (same) return same;
  const name = typed.object_name ?? files[0]?.object_name;
  const now = { ...typed, object: bare(typed.object), object_name: name, verdict: null };
  return now as unknown as View["sources"][number];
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
    return { payload, sources: text ? text.sources.map((x) => sourceView(x, saved.sources)) : saved.sources };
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
