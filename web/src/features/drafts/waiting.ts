// The texts typed over records that wait for the person, those put aside from them, and those begun for new records, as
// rows of «Черновики». What is typed now or is on its way is not among them. Read by the entry in the sidebar with the
// first page: nothing of the editor is loaded with it (write/session.ts, land.ts).
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useOnline } from "../../ui/useOnline";
import type { Kept } from "../versions/kept";
import {
  ASIDE,
  draftMark,
  EDIT,
  idOf,
  JOINING,
  keyInUse,
  keysOf,
  LAID_JOINING,
  loadDraft,
  NEW,
  oldTexts,
  onlyStart,
  onTexts,
  ownDraftKey,
  refOf,
  typedText,
} from "../write/drafts";
import { HAND, livingHands } from "../write/hands";
import type { Draft, LaidAs } from "../write/proposal";
import { rests } from "../write/rest";
import type { Session } from "../write/session";
import { usePending, wayOf } from "../write/submitQueue";

/** What a row says of its text (FINAL 22). half: begun and left; no: it was to be in amemo and is not; here: it stays
 * on this device, and that is right; gone: the person put it away. */
export type DraftState = "half" | "no" | "here" | "gone";
/** no: the sentence under the mark. apart: another changed the record; changed: it is not known who. */
export type DraftReason = "silent" | "conflict" | "rejected" | "changed" | "apart";
export interface Saying {
  state: DraftState;
  reason?: DraftReason;
  /** rejected: what the check said. */
  why?: string;
}

export interface WaitingText extends Saying {
  key: string;
  /** The first words; "": it has none. */
  title: string;
  at: number | null;
  /** The crystal of its record; undefined: a new one goes where new ones go. */
  crystal?: string | null;
  /** The server has no such record any more. */
  lost?: true;
  /** «Объединить…» with what was saved since is begun: it opens as it was left. */
  joins?: true;
  /** The joining of two versions: the other one, and what the two are compared from. */
  versions?: { at: string; base?: "taken" };
}
type Lives = (text: Session) => boolean;

const LAID: Record<LaidAs, DraftState> = { undone: "half", other: "half", private: "here", removed: "gone" };

const firstLine = (text?: string) => (text ?? "").trim().split("\n")[0] ?? "";
const titleOf = (text: Draft) => {
  const { label, summary, body, deviation: d } = text;
  return [label, summary, typedText(text), body, d?.decided, d?.wasText].map(firstLine).find(Boolean) ?? "";
};

/** What is said of a text that waits for the person; null: it does not. */
function sayingOf(key: string, s: Session, lives: Lives, online: boolean): Saying | null {
  if (s.state === "written" || s.state === "shared" || keyInUse(key)) return null;
  if (wayOf(idOf(key))) return null;
  if (s.state === "refused") return { state: "no", reason: "rejected", why: s.why };
  if (s.state === "apart") return { state: "no", reason: "apart" };
  if (s.state === "held") return { state: "half" };
  if (s.hand === HAND ? rests(key) : lives(s)) return null;
  if (s.state !== "ended") return { state: "half" };
  if (!s.silent) return null;
  // without a network it goes by itself, once there is one
  return s.silent.away || !online ? { state: "here" } : { state: "no", reason: "silent" };
}

/** The joinings this person has begun, by their keys. */
function joinings(prefix: string, by: string): [string, Kept][] {
  return keysOf(prefix).flatMap((key): [string, Kept][] => {
    const its = `${prefix}${refOf(key)}${by && `:${by}`}`;
    // one put away has an id of its own at the end
    const own = prefix === JOINING ? /^$/ : /^:[^:]+$/;
    if (!key.startsWith(its) || !own.test(key.slice(its.length))) return [];
    try {
      const kept = JSON.parse(draftMark(key) ?? "null") as Kept | null;
      return kept && !kept.over && Object.keys(kept.choices).length ? [[key, kept]] : [];
    } catch {
      return [];
    }
  });
}

/** by: who is here (drafts.authorOf). writes: only one who may write sees a text nobody signed. */
function waitingTexts(by: string, writes: boolean, lives: Lives, online: boolean): WaitingText[] {
  const row = (key: string, more: Partial<WaitingText>): WaitingText => {
    const d = loadDraft(key);
    return { key, title: d ? titleOf(d) : "", at: null, state: "half", ...more };
  };
  const begun = joinings(JOINING, by);
  /** The joining of this very text: one begun over another revision is over. */
  const joins = (key: string, s: Session) =>
    begun.some(
      ([of, { way, heads }]) => way === "draft" && refOf(of) === refOf(key) && heads.mine === s.base?.id,
    );
  const typed = [...keysOf(EDIT), ...keysOf(NEW)].flatMap((key) => {
    const d = loadDraft(key);
    const s = d?.session;
    const says = d && s?.by === by && !onlyStart(d) ? sayingOf(key, s, lives, online) : null;
    if (!s || !says) return [];
    const about = { at: s.at, crystal: s.crystal ?? (key.startsWith(NEW) ? undefined : null), lost: s.gone };
    if (s.state !== "ended" && joins(key, s)) return [row(key, { ...about, joins: true })];
    return [row(key, { ...about, ...says })];
  });
  const old = writes ? oldTexts().filter((key) => !keyInUse(key)) : [];
  const aside = keysOf(ASIDE).flatMap((key) => {
    const d = loadDraft(key);
    if (!d?.kept || (d.session ? d.session.by !== by : !writes)) return [];
    const { crystal = null, gone } = d.session ?? {};
    return [row(key, { at: d.kept.at, crystal, lost: gone, state: LAID[d.kept.as] })];
  });
  const join = ([key, { title = "", at, heads, way, away }]: [string, Kept]): WaitingText => ({
    key,
    title,
    at: away ?? at,
    crystal: null,
    state: away ? "gone" : "half",
    versions: { at: heads.other, ...(way === "taken" ? { base: way } : {}) },
  });
  const two = [...begun.filter(([, x]) => x.way !== "draft"), ...joinings(LAID_JOINING, by)].map(join);
  return [
    ...typed,
    ...old.map((key) => row(key, key.startsWith(NEW) ? {} : { crystal: null })),
    ...aside,
    ...two,
  ];
}

/** The list as it is now; drawn anew when it changes, not with each letter typed. by null: nobody is known yet. */
export function useWaitingTexts(by: string | null, writes: boolean): WaitingText[] {
  // until it is known which windows are open, their texts are not called unsaved
  const [lives, setLives] = useState<Lives>(() => () => true);
  usePending(); // one that comes back without an answer waits again
  const online = useOnline();
  const now = useSyncExternalStore(
    onTexts,
    () => (by === null ? "[]" : JSON.stringify(waitingTexts(by, writes, lives, online))),
    () => "[]",
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: now — another text may belong to another window
  useEffect(() => {
    let here = true;
    void livingHands().then((living) => here && setLives(() => living));
    return () => {
      here = false;
    };
  }, [now]);
  return useMemo(() => JSON.parse(now) as WaitingText[], [now]);
}

/** The page of a new record: its own draft, the record it was begun at, and where it goes. */
type Begun = {
  kind?: "deviation";
  was?: string;
  draft?: string;
  answers?: string;
  about?: string;
  related?: string;
  folder?: string;
  crystal?: string;
};
type Place = ({ ref: string } & Pick<WaitingText, "versions">) | { search: Begun };

/** What a new text was begun at, by the key of that place. */
function begunAt(place: string | undefined, d: Draft | null): Begun {
  // it has a form of its own, which finds the rest in the draft
  if (d?.deviation) return { kind: "deviation", was: d.deviation.was?.ref };
  const from = place?.slice(NEW.length) ?? "none";
  if (from === "none" || !d) return {};
  if (d.links?.answers?.includes(from)) return { answers: from };
  // the page it was begun on: what it is about, unless «О чём» says another thing
  const about = d.values.about;
  const its = Array.isArray(about) && (!about.length || about.some((x: unknown) => x === from));
  return its ? { about: from } : { related: from };
}

/** Where the text goes on: its record, the versions of it that are joined, or the page of a new one. */
export function goOn({ key, versions }: Pick<WaitingText, "key" | "versions">): Place {
  const d = loadDraft(key);
  if (!key.startsWith(NEW)) return { ref: refOf(key), versions };
  const prefix = ownDraftKey("");
  if (!key.startsWith(prefix)) return { search: begunAt(key, d) };
  const { begun, crystal } = d?.session ?? {};
  // a draft of its own: the place stands in the text, not in the key
  return {
    search: {
      draft: key.slice(prefix.length),
      ...begunAt(d?.beside, d),
      ...(begun?.folder === undefined ? {} : { folder: begun.folder || "-" }),
      ...(crystal ? { crystal } : {}),
    },
  };
}
