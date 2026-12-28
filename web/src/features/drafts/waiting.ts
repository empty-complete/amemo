// The texts typed over records that wait for the person, those put aside from them, and those begun for new records, as
// rows of «Черновики». What is typed now or is on its way is not among them. Read by the entry in the sidebar with the
// first page: nothing of the editor is loaded with it (write/session.ts, land.ts).
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ASIDE,
  draftMark,
  dropDraft,
  EDIT,
  idOf,
  keyInUse,
  keysOf,
  loadDraft,
  NEW,
  oldTexts,
  onlyStart,
  onTexts,
  ownDraftKey,
  refOf,
  saveDraft,
  typedText,
} from "../write/drafts";
import { HAND, livingHands } from "../write/hands";
import type { Draft } from "../write/proposal";
import { rests } from "../write/rest";
import type { Session } from "../write/session";
import { usePending, wayOf } from "../write/submitQueue";

export interface WaitingText {
  key: string;
  /** The first words; "": it has none. */
  title: string;
  at: number | null;
  /** The crystal of its record; undefined: a new one goes where new ones go. */
  crystal?: string | null;
  /** The key of the sentence that says why it waits, and what stands in it. */
  says: string;
  why?: string;
}
type Lives = (text: Session) => boolean;

const NOT_SAVED = "session.typed";
const SAYS: Partial<Record<Session["state"], string>> = {
  held: "session.held",
  refused: "session.refused",
  apart: "session.changed",
};
const LAID: Record<NonNullable<Draft["kept"]>["as"], string> = {
  undone: "session.undone",
  removed: "session.removed",
  private: "drafts.reason.public_saved",
  other: NOT_SAVED,
};

const firstLine = (text?: string) => (text ?? "").trim().split("\n")[0] ?? "";
const titleOf = (text: Draft) => {
  const { label, summary, body, deviation: d } = text;
  return [label, summary, typedText(text), body, d?.decided, d?.wasText].map(firstLine).find(Boolean) ?? "";
};

/** Why the text of a record waits for the person; null: it does not. */
function reasonOf(key: string, s: Session, lives: Lives): string | null {
  if (s.state === "written" || s.state === "shared" || keyInUse(key)) return null;
  if (wayOf(idOf(key))) return null;
  const waits = s.state === "held" && key.startsWith(NEW) ? "session.held_new" : SAYS[s.state];
  if (waits) return s.state === "refused" && !s.why ? "session.failed" : waits;
  if (s.hand === HAND ? rests(key) : lives(s)) return null;
  if (s.state === "ended") return s.silent ? "session.offline" : null;
  return NOT_SAVED;
}

/** by: who is here (drafts.authorOf). writes: only one who may write sees a text nobody signed. */
function waitingTexts(by: string, writes: boolean, lives: Lives): WaitingText[] {
  const row = (key: string, more: Partial<WaitingText>): WaitingText => {
    const d = loadDraft(key);
    return { key, title: d ? titleOf(d) : "", at: null, says: NOT_SAVED, ...more };
  };
  const typed = [...keysOf(EDIT), ...keysOf(NEW)].flatMap((key) => {
    const d = loadDraft(key);
    const s = d?.session;
    const says = d && s?.by === by && !onlyStart(d) ? reasonOf(key, s, lives) : null;
    const crystal = s?.crystal ?? (key.startsWith(NEW) ? undefined : null);
    return s && says ? [row(key, { at: s.at, crystal, says, why: s.why })] : [];
  });
  const old = writes ? oldTexts().filter((key) => !keyInUse(key)) : [];
  const aside = keysOf(ASIDE).flatMap((key) => {
    const d = loadDraft(key);
    if (!d?.kept || (d.session ? d.session.by !== by : !writes)) return [];
    return [row(key, { at: d.kept.at, crystal: d.session?.crystal ?? null, says: LAID[d.kept.as] })];
  });
  return [...typed, ...old.map((key) => row(key, key.startsWith(NEW) ? {} : { crystal: null })), ...aside];
}

/** The list as it is now; drawn anew when it changes, not with each letter typed. by null: nobody is known yet. */
export function useWaitingTexts(by: string | null, writes: boolean): WaitingText[] {
  // until it is known which windows are open, their texts are not called unsaved
  const [lives, setLives] = useState<Lives>(() => () => true);
  usePending(); // one that comes back without an answer waits again
  const now = useSyncExternalStore(
    onTexts,
    () => (by === null ? "[]" : JSON.stringify(waitingTexts(by, writes, lives))),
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
type Place = { ref: string; own: boolean } | { search: Begun };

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

/** Where the text goes on: its record, or the page of a new one. One put aside lies over its record again, unless
 * another text lies there by now; own: the editor is to open with it. */
export function goOn({ key }: Pick<WaitingText, "key">): Place {
  const d = loadDraft(key);
  if (key.startsWith(ASIDE)) {
    const place = EDIT + key.slice(ASIDE.length).replace(/:[^:]+$/, "");
    const own = !!d && draftMark(place) === null;
    if (own) {
      const session = d.session && { ...d.session, state: "typing" as const, hand: HAND };
      saveDraft(place, { ...d, kept: undefined, session });
      dropDraft(key);
    }
    return { ref: refOf(key), own };
  }
  if (key.startsWith(EDIT)) return { ref: refOf(key), own: false };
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
