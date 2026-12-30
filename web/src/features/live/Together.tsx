// «Писать вместе» (spec «Сейчас», «Общий редактор»): ask the one who edits the same record, answer a question, and a
// text left on this computer, in the editor and on the record in reading. What is said of it is in said.ts.
// The shared text itself is collab.ts, loaded only when a room opens.
// Nothing of a person's text goes to the server before both said «Писать вместе».
//
// The ordinary editor stays until the room opened; then what was typed there goes into the shared text as this
// person's own typing, and the shared editor takes its place in the same moment (show). From then on the text is kept
// as one copy (kept.ts), and the ordinary draft holds the body it was opened with: neither ever goes in twice.
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { oneText, ownDescription, wholeText } from "../../ui/textOf";
import type { Landing, SharedText } from "./collab";
import { userOf } from "./cursors";
import { anyText, asRoom, partAside, slotText } from "./fields";
import { findKept, Keeper, type Kept, keptHere } from "./kept";
import type { LivePerson } from "./state";
import { liveStream, type RoomAnswer, useLive } from "./stream";
import "./i18n/load";

/** «Писать вместе» is on screen (it came last, after the return after a break, the drafts and the end of access). */
export const SHOWN = true;
const COMES_BACK = 6000; // ms: a save waits this long for a room that was lost
const CATCHES_UP = 1000; // ms: a save tried again waits this long for the last changes of the others
const WAITS = 20_000; // ms: «Ждём ответа» stands this long; a yes that comes later still opens the room
const ASKED = 5 * 60_000; // ms: a question waits this long for its answer (the server drops it then)
const APART = 10 * 60_000; // ms: after «нет» no «Писать вместе» for so long (the server refuses it too)
const STILL_APART = 60_000; // ms: the server still refuses after a no this page did not hear

/** One who asks to write together: conn is the editor the answer goes to. */
type Question = { conn: string; name: string; at: number };
type Base = { id: string; n: number };
/** The revision the text in the editor began from, with its payload: asking, answering, the return after a break,
 * the kept draft and a save alone all count from it, never from a newer revision read meanwhile. */
type From = Base & { payload?: Record<string, unknown> };
/** The text and the cursor of the ordinary editor that is on the screen. */
export type Typed = Landing & { text: string };

export interface TogetherInput {
  crystal: string | undefined;
  record: string; // atm:… or a bare id, local
  base: From | null;
  slot: string;
  /** The body the editor opened with, when that is the text of the copy left here: back in its room, only what is
   * typed over it since goes in. */
  began?: string;
  /** The ordinary draft as it is now: the payload of base with the typed text, the whole of it (ui/textOf), of the
   * kind chosen there; the texts in the other languages have what a change of the kind put into them. */
  draft: () => Record<string, unknown>;
  /** The editor is open, and this person may write. */
  enabled: boolean;
  /** The editor is open; without it, as enabled. Open and not enabled: the right to write is gone meanwhile. */
  open?: boolean;
  /** The text in the editor began from base. false (another saved meanwhile, the merge not taken yet): counted from
   * base it would take every line of the newer revision as deleted, so «Писать вместе» waits for the merge. */
  fresh?: boolean;
  /** The typed text is in the shared one now: the ordinary draft in the browser keeps this body instead. */
  keepBody?: (body: string) => void;
  /** The service keeps the copy of a shared text (the own amemo). false: the server page, in the browser alone. */
  service?: boolean;
  /** The record is open in reading: its payload as it is now. A text left on this computer is offered there too. */
  reading?: Record<string, unknown>;
  /** Opens the editor of the record, for goOn and «Писать вместе» in reading. None: this person may not write. */
  onOpen?: () => void;
}

export interface Together {
  shared: SharedText | null;
  /** The shared text is on the screen: its room opened and holds what was typed in the ordinary editor. Until then
   * the ordinary editor stays, and what is typed there goes in when the room opens (read-11 live-documents-2). */
  showing: boolean;
  /** While the shared text is on the screen: the body the ordinary draft keeps. */
  body: string | null;
  /** Read the text and cursor. With a position, go there first. No editor in «Исходник». */
  typed: RefObject<((at?: number) => Typed | null) | null>;
  /** The ordinary editor is on the screen (again): a shared text that waits for it may take its place. */
  settle: () => void;
  /** Changes with every event of the room: the editor and the line read it. */
  tick: number;
  /** Who asks to write together, each by name: one answer goes to all of them. */
  question: string[] | null;
  waiting: boolean;
  /** Who was asked, for «Ждём ответа: Анна». */
  asked: string | null;
  /** The yes came, the shared text is opening or waits for the merge. */
  agreed: string | null;
  /** Why «Писать вместе» did not open (failure). */
  failed: string | null;
  apart: string | null;
  /** «Писать вместе» in the open editor: only while another person edits the record. */
  ask: (() => void) | null;
  /** «Писать вместе» in reading: the editor opens, and the one who edits is asked. */
  join: (() => void) | null;
  answer: (yes: boolean) => void;
  save: (
    payload: Record<string, unknown>,
    links?: { src: string; dst: string; rel: string }[],
  ) => Promise<"saved" | "same" | "moved" | "old_server" | "failed">;
  leave: () => void;
  /** All of the text lies in the ordinary draft: its copy goes, and the ordinary editor is on the screen again. */
  dropCopy: () => void;
  /** The copy of the text on the screen is written now. false: this browser has no place for it. */
  keep: () => boolean;
  refused: string | null;
  /** Somebody else edits the record now. */
  others: boolean;
  /** A shared text left on this computer; the page reads it as any typed text (record/useKept.ts). */
  unsaved: Kept | null;
  /** Back into its room with it; none for a person who may not write. */
  goOn: (() => void) | null;
  /** The text is written, put away, or goes on without its room. */
  drop: () => void;
}

const id = (record: string) => record.replace(/^(atm|ent):/, "");

/** Why «Писать вместе» did not open: the reasons of the line (said.ts). */
export function failure(a: { status: number; code?: string } | null): string {
  if (!a || a.status === 0 || a.code === "no_stream") return "offline";
  if (a.code === "open_elsewhere") return "other_tab";
  if (a.code === "live_full" || a.code === "room_full") return "full";
  if (a.code === "forbidden") return "read_only";
  if (a.code === "base_unknown" || a.code === "not_found" || a.code === "gone") return "record_closed";
  if (a.code === "private_mark") return "private";
  if (a.code === "too_large") return "too_long";
  if (a.code === "nobody") return "nobody";
  return a.status >= 500 ? "offline" : "failed";
}

/** The others who edit the record: only they can be asked, not my own other computer. */
const editors = (people: LivePerson[] | undefined, you: string | undefined) =>
  (people ?? []).filter((p) => p.uid !== you);

/** Whether the text of the room, in another language than this screen, still waits for what the ordinary draft put into
 * it: only a change of the kind writes there, with the words of «Решили». Where another changed those in the room, or
 * the text has them already, nothing is put in. */
function movedThere(inst: SharedText, stored: Record<string, unknown> | undefined): boolean {
  const said = slotText(stored, inst.slot, "description");
  if (said !== slotText(inst.fields, inst.slot, "description")) return false;
  const live = inst.text.toString();
  return said ? wholeText({ body: live, description: said }) !== live : !inst.o.kept;
}

/** The copy of a shared text for this computer, with the letters another tab of this browser kept. */
const copyOf = (inst: SharedText) => (other: Kept | null) => {
  if (other) inst.adopt(other);
  return inst.kept();
};

export function useTogether(i: TogetherInput): Together {
  const { t } = useTranslation();
  const [shared, setShared] = useState<SharedText | null>(null);
  // the shared text on the screen, with the ordinary one it took the place of: its text and its language
  const [onScreen, setOnScreen] = useState<{ text: SharedText; body: string; slot: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [waiting, setWaiting] = useState(false);
  const [apart, setApart] = useState<{ name: string; ms: number } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [agreed, setAgreed] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<Kept | null>(null);
  const input = useRef(i);
  input.current = i;
  // the shared text of this editor, and the one that is on the screen: true at once, before React renders
  const current = useRef<SharedText | null>(null);
  const shown = useRef<SharedText | null>(null);
  const typed = useRef<((at?: number) => Typed | null) | null>(null);
  const liveNow = useLive(i.crystal);
  const you = liveNow?.you?.name ?? null;
  const youRef = useRef(you);
  youRef.current = you;
  const crystal = i.crystal;
  const record = id(i.record);
  const service = i.service !== false;
  const open = i.open ?? i.enabled;
  const offered = !!crystal && liveStream.together(crystal);
  const can = i.enabled && offered;
  const reading = !!i.reading && !open;
  const [whom] = editors(liveNow?.editing?.[record], liveNow?.you?.uid);
  const someone = !!whom;
  const fresh = i.fresh !== false;
  const keeper = useMemo(() => new Keeper(record, service), [record, service]);
  // a copy on its way into its room makes no second shared text
  const going = useRef(false);
  // the editor of this opening had a room already: the text it was opened with is in it, and not on the screen
  const went = useRef(false);
  // pressed in reading: what the editor does once it is open
  const wants = useRef<"go_on" | "ask" | null>(null);
  // who is asked then: they may be gone by that time, and the line names them
  const sought = useRef<string | null>(null);
  // which search of a left text counts: the last one. It starts after a written or deleted copy is gone (dropped)
  const search = useRef(0);
  const dropped = useRef<Promise<void>>(Promise.resolve());
  const enter = useRef<(kept: Kept) => void>(() => {});

  /** Out of the shared text: the ordinary editor is on the screen again. */
  const leave = useCallback(() => {
    current.current?.leave();
    current.current = null;
    shown.current = null;
    setShared(null);
    setOnScreen(null);
    setAgreed(null);
  }, []);

  /** A shared text left on this computer is offered: on the record in reading, when the editor opens, and again after
   * a room that did not open. Begun in reading, it goes on here without a second press. */
  const offer = useCallback(() => {
    const turn = ++search.current;
    const find = () => {
      const now = input.current;
      return findKept(record, service, now.enabled ? now.base?.payload : now.reading);
    };
    void dropped.current.then(find).then((kept) => {
      const now = input.current;
      if (turn !== search.current || current.current || id(now.record) !== record) return;
      if (!now.enabled && !now.reading) return;
      going.current = false;
      const goes = now.enabled && wants.current === "go_on";
      if (goes) wants.current = null;
      if (kept && goes) enter.current(kept);
      else setUnsaved(kept);
    });
  }, [record, service]);

  const giveUp = (why: string) => {
    leave();
    setFailed(why);
    offer();
  };

  /** The room is open: what was typed in the ordinary editor goes in as this person's typing, and the shared editor
   * takes its place, all in one step, so that no letter falls between the two. */
  const show = (inst: SharedText) => {
    const now = input.current;
    if (current.current !== inst || shown.current === inst || inst.state !== "open") return;
    if (!now.enabled || now.fresh === false) return;
    // the text field of the editor holds all the words of the record, those of description too
    const stored = now.base?.payload;
    const base = stored && oneText(stored);
    const opened = slotText(base, now.slot);
    const draft = now.draft();
    const text = slotText(draft, now.slot);
    // no editor on the screen yet: the ordinary draft is all there is
    const here = typed.current ? typed.current() : { text, anchor: 0, head: 0, focused: false };
    if (!here) return; // «Исходник» is open: once it closes
    // the room keeps the words of description beside its text: a change of them here has no place in it, and a kind
    // with a field of that name would take them for its own
    const from = (inst.o.kept && !went.current && now.began) || opened;
    const takes = !!stored && partAside(stored) && ownDescription(draft);
    if (partAside(inst.fields) && (here.text !== from || takes)) return giveUp("failed");
    shown.current = inst;
    went.current = true;
    // a room in another language of the body: this text is another field, and goes with the other ones at the save.
    // A record without a text has one only, in the language the room gave it
    const one = inst.slot === now.slot || !anyText(base);
    const own = one ? opened : here.text;
    const other = !one && movedThere(inst, stored);
    const why = one
      ? inst.carry(from, here.text)
      : other && inst.carry(slotText(base, inst.slot), slotText(draft, inst.slot));
    if (why) return giveUp(why);
    if (!one && here.text !== from) inst.beside = { slot: now.slot, text: here.text };
    inst.land(here.text, here);
    // first the copy with these letters, then the ordinary draft without them
    if (keeper.now(copyOf(inst))) now.keepBody?.(own);
    setAgreed(null);
    flushSync(() => setOnScreen({ text: inst, body: own, slot: now.slot }));
  };

  /** The copy of a written text goes (below). */
  const letGo = useRef<(inst: SharedText) => void>(() => {});
  /** Every change of a shared text. */
  const follow = useRef<(inst: SharedText) => void>(() => {});
  follow.current = (inst) => {
    if (current.current !== inst) return;
    if (shown.current !== inst) {
      // refused at the door, or the room never opened: the line says why, the editor stays as it was
      if (inst.state === "closed" || (inst.state === "offline" && !inst.opened))
        return giveUp(failure(inst.refusal));
      show(inst);
    } else if (inst.mine) keeper.soon((other) => (current.current === inst ? copyOf(inst)(other) : null));
    setTick((n) => n + 1);
  };
  const settle = useCallback(() => {
    if (current.current) follow.current(current.current);
  }, []);

  const enterRoom = useCallback(
    async (room: string, key: string, kept?: Kept) => {
      setFailed(null); // an old refusal never comes back after this text is closed
      setRefused(null);
      let made: SharedText | null = null;
      try {
        const { SharedText } = await import("./collab");
        if (current.current || !input.current.enabled) return;
        const inst: SharedText = new SharedText({
          crystal: crystal ?? "",
          record,
          room,
          key,
          me: userOf(youRef.current, 0, t("live.someone")),
          slot: input.current.slot,
          kept,
          post: (body) => liveStream.room(crystal ?? "", body),
          from: () => input.current.base?.payload,
          fromId: () => input.current.base?.id,
          here: () => (shown.current === inst ? (typed.current?.() ?? null) : null),
          onChange: () => follow.current(inst),
          others: (origin) => keeper.others(origin),
          onMoved: (was, all) => {
            if (current.current !== inst) return;
            // another tab may have kept letters of the old text: its copy is laid aside then, not deleted
            if (all) void keeper.drop(was);
            keeper.now(copyOf(inst));
            // the editor of the new document takes the place of the old one at once: no letter falls between the two
            flushSync(() => setTick((n) => n + 1));
          },
          onRefused: (code) => setRefused(code === "private_mark" ? "private" : code),
        });
        made = inst;
      } catch {
        // the copy cannot be read, or this part of the app did not load
        setAgreed(null);
        setFailed("failed");
        offer();
        return;
      }
      current.current = made; // a room.open that comes before the next render reaches it
      setShared(made);
      void made.enter();
    },
    [crystal, record, t, offer, keeper],
  );

  enter.current = (kept) => {
    going.current = true;
    setUnsaved(null);
    void enterRoom(kept.room, kept.key, kept);
  };

  // asked in this opening of the editor, and not answered yet: a yes to an older question opens nothing
  const due = useRef(false);
  // a yes that came while the text was not fresh: entered once the merge is taken (read-6 live-moved-2)
  const later = useRef<{ room: string; key: string } | null>(null);

  // the events of shared texts for this record
  useEffect(() => {
    if (!crystal) return;
    return liveStream.onRoom((event, data) => {
      const same = id(String(data.record ?? "")) === record;
      const from = data.from as { name?: string | null } | undefined;
      const name = from?.name?.trim() || t("live.someone");
      if (event === "ask" && same) {
        const conn = String(data.conn ?? "");
        setQuestions((all) => [...all.filter((x) => x.conn !== conn), { conn, name, at: Date.now() }]);
      } else if (event === "answer" && same) {
        const mine = due.current;
        due.current = false;
        setWaiting(false);
        const yes = data.yes === true && typeof data.room === "string" && typeof data.key === "string";
        if (!yes) return setApart({ name, ms: APART });
        // the editor was closed: there is no text to go in with. Another shared text is open here: that one stays
        if (!mine || !input.current.enabled || current.current) return;
        setFailed(null);
        setAgreed(name);
        const given = { room: String(data.room), key: String(data.key) };
        if (input.current.fresh === false) later.current = given;
        else void enterRoom(given.room, given.key);
      } else if (current.current && (same || data.room === current.current.o.room)) {
        const inst = current.current;
        const mine = inst.mine;
        inst.receive(event, data);
        // another wrote everything typed here too: the copy of this computer says nothing new
        if (event === "room.saved" && mine && !inst.mine) letGo.current(inst);
      }
    });
  }, [crystal, record, enterRoom, t]);

  // the merge is taken: the text on the screen may go into a shared one. Not from inside React's own step (flushSync)
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => {
      const wait = later.current;
      later.current = null;
      if (wait) void enterRoom(wait.room, wait.key);
      else settle();
    }, 0);
    return () => clearTimeout(timer);
  }, [fresh, enterRoom, settle]);

  // «Ждём ответа» ends by itself: «Писать вместе» can be pressed again, and a late yes still opens the room
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(false), WAITS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // «Нет сети» of a question that did not go out: «Писать вместе» can be pressed again
  useEffect(() => {
    if (failed !== "offline") return;
    const timer = setTimeout(() => setFailed(null), WAITS);
    return () => clearTimeout(timer);
  }, [failed]);

  // a no counts for ten minutes, also when the editor is closed and opened meanwhile
  useEffect(() => {
    if (!apart) return;
    const timer = setTimeout(() => setApart(null), apart.ms);
    return () => clearTimeout(timer);
  }, [apart]);

  // a question goes when the server takes no answer to it any more; the oldest stands first
  useEffect(() => {
    const [first] = questions;
    if (!first) return;
    const gone = () => setQuestions((all) => all.filter((x) => x !== first));
    const timer = setTimeout(gone, first.at + ASKED - Date.now());
    return () => clearTimeout(timer);
  }, [questions]);

  // the one who was asked closed the editor: nobody is left to answer. Somebody edits again: that is no longer so
  useEffect(() => {
    if (someone || !waiting || !can) return;
    setWaiting(false);
    setFailed("nobody");
  }, [someone, waiting, can]);
  useEffect(() => {
    if (someone) setFailed((why) => (why === "nobody" ? null : why));
  }, [someone]);

  /** The last letters are kept, then the room is told. */
  const close = useCallback(() => {
    const inst = current.current;
    if (!inst) return;
    if (shown.current === inst) keeper.hurry(copyOf(inst));
    leave();
  }, [keeper, leave]);

  /** An ended text leaves the screen once its copy is kept. false: no copy, so it stays there, to copy. */
  const putAway = useCallback(() => {
    const inst = current.current;
    if (inst && !keeper.now(copyOf(inst))) return false;
    leave();
    return true;
  }, [keeper, leave]);

  // the stream opened anew: with the old one the server took this editor out of its room. A text that ended with the
  // access (another sign-in since) is offered again
  const hellos = liveNow?.hellos ?? 0;
  const heard = useRef(hellos);
  useEffect(() => {
    if (heard.current === hellos) return;
    heard.current = hellos;
    if (current.current?.ended === "closed" && input.current.enabled) {
      if (putAway()) offer();
    } else current.current?.broken();
  }, [hellos, putAway, offer]);

  // the editor closed, or the page goes away: out of the room, nothing lost
  useEffect(() => {
    if (!open) return;
    return () => {
      went.current = false;
      later.current = null;
      due.current = false;
      wants.current = null;
      setUnsaved(null);
      setWaiting(false);
      setAgreed(null);
      setFailed(null);
      close();
    };
  }, [open, close]);

  // the editor opened: a text left here is offered. The right to write went meanwhile: the shared text ends, and goes
  // on in the ordinary editor (RecordEditor)
  useEffect(() => {
    if (!open) return;
    const inst = current.current;
    if (i.enabled) {
      if ((inst?.ended === "read_only" || inst?.ended === "closed") && !putAway()) return;
      setFailed(null);
      offer();
      return;
    }
    later.current = null;
    setWaiting(false);
    if (inst && shown.current === inst) return inst.end("read_only");
    leave();
    if (crystal) setFailed("read_only");
  }, [open, i.enabled, crystal, offer, putAway, leave]);

  // the record in reading: a text left here is offered on it, once per opening. The service is asked only when the
  // crystal has the channel or a copy lies in this browser
  const channel = !!liveNow?.live;
  const looked = useRef(false);
  useEffect(() => {
    if (!reading) return;
    return () => {
      looked.current = false;
      search.current += 1;
      setUnsaved(null);
    };
  }, [reading]);
  useEffect(() => {
    if (!reading || looked.current || !(channel || keptHere(record))) return;
    looked.current = true;
    offer();
  }, [reading, channel, record, offer]);

  useEffect(() => {
    const keep = () => {
      const inst = current.current;
      if (inst && shown.current === inst) keeper.hurry(copyOf(inst));
    };
    const hidden = () => document.hidden && keep();
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [keeper]);

  const goOn = () => {
    if (!unsaved || going.current || current.current) return;
    if (input.current.enabled) return enter.current(unsaved);
    // in reading: the editor opens, and the text goes on in it
    wants.current = "go_on";
    setUnsaved(null);
    input.current.onOpen?.();
  };

  const drop = () => {
    const origin = unsaved?.origin ?? null;
    setUnsaved(null);
    dropped.current = keeper.drop(origin);
  };

  const ask =
    can && fresh && !shared && !waiting && !apart && whom
      ? () => {
          const name = whom.name?.trim() || null;
          due.current = true;
          setFailed(null);
          setWaiting(true);
          setAsked(name);
          void liveStream.room(crystal ?? "", { type: "ask", record }).then((a) => {
            if (a.ok) return;
            setWaiting(false);
            // the no was said before this page was opened: the server keeps it
            if (a.code === "asked") setApart({ name: name ?? t("live.someone"), ms: STILL_APART });
            else setFailed(failure(a));
          });
        }
      : null;
  const asks = useRef(ask);
  asks.current = ask;

  // «Писать вместе» pressed in reading: the editor is open now, and the one who edits is asked
  useEffect(() => {
    if (!can || !fresh || wants.current !== "ask") return;
    wants.current = null;
    if (asks.current) asks.current();
    else {
      setAsked(sought.current);
      setFailed("nobody");
    }
  }, [can, fresh]);

  const join =
    reading && i.onOpen && offered && whom && !apart && !unsaved
      ? () => {
          wants.current = "ask";
          sought.current = whom.name?.trim() || null;
          input.current.onOpen?.();
        }
      : null;

  /** One answer for everyone who asks. Only one who is in the room lets another in, so the first yes makes the room,
   * and the others get theirs once it is open here. */
  const answer = (yes: boolean) => {
    if (!questions.length || !crystal) return;
    if (yes && !current.current && input.current.fresh === false) return; // after the merge only
    setQuestions([]);
    const conns = questions.map((x) => x.conn);
    const say = (to: string) =>
      liveStream.room(crystal, {
        type: "answer",
        record,
        to,
        yes,
        ...(yes ? { slot: input.current.slot } : {}),
      });
    if (!yes) {
      for (const to of conns) void say(to);
      return;
    }
    const tell = async () => {
      // already in the room: a yes only lets the third one in; this text stays, whatever the answer (another member
      // may have let her in first: 409 no_question changes nothing here)
      let inside = !!current.current;
      let no: RoomAnswer | null = null;
      for (const to of conns) {
        if (inside && !(await current.current?.opens(COMES_BACK))) return;
        const a = await say(to);
        if (inside) continue;
        const { room, key } = a.json ?? {};
        if (a.ok && typeof room === "string" && typeof key === "string") {
          await enterRoom(room, key);
          inside = true;
        } else no = a; // this one asks no more: the next may
      }
      if (!inside) setFailed(failure(no));
    };
    void tell();
  };

  /** The payload of the form with the body as a shared text saves it: the editor wrote the live text into the slot of
   * its own language, and that goes only as the room's slot. The body otherwise stays as the editor opened it (read-8
   * live-witness-0), with what was typed in the language of this screen before the shared text opened. */
  const withBody = (inst: SharedText, payload: Record<string, unknown>) => {
    const stored = input.current.base?.payload;
    const own = { ...payload };
    if (!stored) return own;
    // With a change of the kind, there and back too, the form moved «Решили» into the text of the other language.
    const fields = ownDescription(stored) ? payload : asRoom(stored, inst.fields);
    const body = { ...((fields.body as Record<string, unknown> | undefined) ?? {}) };
    // its language is the one it was opened in, whatever the screen speaks now
    const was = onScreen?.text === inst ? onScreen : null;
    const opened = was && slotText(oneText(stored), was.slot);
    if (was && inst.slot !== was.slot && was.body !== opened) body[was.slot] = inst.beside?.text ?? was.body;
    if (Object.keys(body).length) own.body = body;
    else delete own.body;
    return own;
  };

  /** The text is written: the copy of this computer goes (the service applies the same rule), unless another tab of
   * this browser kept letters in it that are not here. */
  const forget = (inst: SharedText) => {
    const other = keeper.other();
    if (!other || inst.holds(other)) dropped.current = keeper.drop(inst.origin);
  };
  letGo.current = forget;

  const dropCopy = () => {
    const inst = current.current;
    if (!inst) return;
    forget(inst);
    leave();
  };
  const keep = () => {
    const inst = shown.current;
    return !inst || keeper.now(copyOf(inst));
  };

  // the [[links]] of the text go with it, resolved by name here, as in a plain save: the text holds names only
  const save = async (
    payload: Record<string, unknown>,
    links: { src: string; dst: string; rel: string }[] = [],
  ) => {
    const inst = current.current;
    if (!inst) return "failed" as const;
    // what the payload is counted from: the form takes the values of others in while the save goes on
    const start = inst.counted();
    const own = withBody(inst, payload);
    // the client throws on every refusal (ApiError): caught here, so the editor never stays busy
    const submit = (proposal: Record<string, unknown>) =>
      api
        .POST("/submit", { body: { proposals: [proposal as never], links: links as never } })
        .catch((e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "")));
    type Sent = Awaited<ReturnType<typeof submit>>;
    const refusal = (sent: Sent) =>
      sent instanceof ApiError
        ? { status: sent.status, code: sent.code }
        : sent.error
          ? { status: sent.response.status, code: (sent.error as { code?: string }).code }
          : null;
    const done = async (sent: Sent) => {
      const no = refusal(sent);
      // a server before card_home would erase fields of this card: pressing again would end the same way
      if (no?.code === "card_home_old") return "old_server" as const;
      if (no) return no.status === 409 ? ("moved" as const) : ("failed" as const);
      const unchanged = (sent as { data?: { same?: string } }).data?.same === "main";
      // the text was the record's already, and the server wrote nothing of the batch: the links go alone
      if (unchanged && links.length) {
        const body = { proposals: [], links: links as never, ...(crystal ? { crystal } : {}) };
        const written = await api.POST("/submit", { body }).catch(() => null);
        if (!written || written.error) return "failed" as const;
      }
      // saved, and this person stays in the text: from here on a copy is kept only of what is typed here after the
      // frozen version, never of what the others type (read-6 live-moved-3)
      inst.written(youRef.current, unchanged);
      if (!inst.mine) forget(inst);
      return unchanged ? ("same" as const) : ("saved" as const);
    };
    // a room lost meanwhile (a restart, a new stream) opens again by itself: the same step once more then
    const frozen = async () => {
      let a = await inst.freeze();
      if (!a.ok && (await inst.opens(COMES_BACK))) a = await inst.freeze();
      return a.ok && typeof a.json?.version === "number" ? a.json.version : null;
    };
    // a plain edit from the room's base, without a signature (room): a field the room never takes, or the text
    // moved under the save twice. Its payload is the room's with only this person's changes over it, so it holds
    // everything up to the room's base; the server's check of the revision stops it if another saved meanwhile.
    // A server that offers together_alone takes the room version it was frozen at: it writes that text and merges the
    // revision into the room from it, so a line typed meanwhile is not doubled (read-8 live-witness-2)
    const alone = async () => {
      let version: number | null = null;
      if (liveStream.get(crystal ?? "")?.features?.includes("together_alone")) {
        version = await frozen();
        if (version === null) return "failed" as const;
        // its payload is made here, over the fields of that very version: also those another has just set
        await inst.reaches(version, CATCHES_UP);
        if (inst.version < version) return "failed" as const;
      } else inst.mark();
      return done(
        await submit({
          target: "atom",
          record_id: record,
          payload: inst.alonePayload(own, start),
          ...(inst.baseN ? { base_revision: inst.baseN } : {}),
          room: inst.o.room,
          ...(version !== null ? { room_version: version } : {}),
        }),
      );
    };
    // the title, tags and properties changed here go into the room first: the frozen version holds them
    let fields = await inst.putFields(own, { start });
    if (fields === "lost" && (await inst.opens(COMES_BACK))) fields = await inst.putFields(own, { start });
    if (fields === "lost") return "failed" as const;
    if (fields === "moved") return "moved" as const;
    if (fields === "plain") return alone();
    for (let tries = 0; tries < 2; tries++) {
      const version = await frozen();
      if (version === null) return "failed" as const;
      if (tries) await inst.reaches(version, CATCHES_UP); // refused once: the change that moved it may be on its way
      const text = inst.roomPayload(); // the room's fields and text: what the other one changed stays
      inst.sends({ version, payload: text });
      const sent = await submit({
        target: "atom",
        record_id: record,
        payload: text,
        together: { room: inst.o.room, version },
      });
      const no = refusal(sent);
      if (no) inst.sends(null);
      // the text moved after the freeze, or the room was made again: frozen again
      if (!(no?.status === 409 && (no.code === "room_text" || no.code === "room_moved"))) return done(sent);
    }
    return alone();
  };

  const showing = !!shared && onScreen?.text === shared;
  return {
    shared,
    showing,
    body: showing ? (onScreen?.body ?? null) : null,
    typed,
    settle,
    tick,
    // a question this text cannot take («Писать вместе» after the merge) is not shown: another one in the editor
    // answers
    question:
      questions.length && i.enabled && (fresh || showing) ? [...new Set(questions.map((x) => x.name))] : null,
    waiting,
    asked,
    agreed,
    failed,
    apart: apart?.name ?? null,
    ask,
    join,
    answer,
    save,
    leave,
    dropCopy,
    keep,
    refused,
    others: someone,
    unsaved,
    goOn: crystal && (i.enabled || (reading && i.onOpen)) ? goOn : null,
    drop,
  };
}
