// «Вместе» (spec «Сейчас», «Общий редактор»): ask the one who edits the same record, answer a question, the line of
// the shared text above the editor, and a text left on this computer, in the editor and on the record in reading.
// The shared text itself is collab.ts, loaded only when a room opens.
// Nothing of a person's text goes to the server before both said «Вместе».
//
// The ordinary editor stays until the room opened; then what was typed there goes into the shared text as this
// person's own typing, and the shared editor takes its place in the same moment (show). From then on the text is kept
// as one copy (kept.ts), and the ordinary draft holds the body it was opened with: neither ever goes in twice.
import { Button } from "@heroui/react";
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { More } from "../../ui/More";
import { oneText } from "../../ui/textOf";
import { useCopy } from "../../ui/useCopy";
import { draftFile } from "../write/drafts";
import type { Landing, SharedText } from "./collab";
import { userOf } from "./cursors";
import { Face } from "./Face";
import { anyText, asRoom, type OwnText, partAside, slotText } from "./fields";
import { findKept, Keeper, type Kept, keptHere } from "./kept";
import { Left } from "./Left";
import { words } from "./LiveStrip";
import { type LivePerson, liveLine } from "./state";
import { liveStream, type RoomAnswer, useLive } from "./stream";
import "./i18n/load";

/** «Вместе» is on screen (it came last, after the return after a break, the drafts and the end of access). */
export const SHOWN = true;
const SAVED_FOR = 5000; // ms: «Записано: Борис, 14:32» stands this long
const COMES_BACK = 6000; // ms: a save waits this long for a room that was lost
const CATCHES_UP = 1000; // ms: a save tried again waits this long for the last changes of the others
const WAITS = 20_000; // ms: «Ждём ответа» stands this long; a yes that comes later still opens the room
const ASKED = 5 * 60_000; // ms: a question waits this long for its answer (the server drops it then)
const APART = 10 * 60_000; // ms: after «нет» there is no «Вместе» for so long (the server refuses it too)
const STILL_APART = 60_000; // ms: the server still refuses after a no this page did not hear
/** The words of a «Вместе» that did not open. */
const FAILED: Record<string, string> = {
  full: "live.full",
  offline: "live.offline",
  other_tab: "live.other_tab",
  read_only: "live.read_only",
  record_closed: "live.record_closed",
  private: "live.private",
  too_long: "live.too_long",
  id: "live.link_by_name",
  nobody: "live.nobody",
  failed: "live.not_together",
};

/** One who asks «вместе?»: conn is the editor the answer goes to. */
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
  /** The ordinary draft as it is now: the payload of base with the typed text, the whole of it (ui/textOf). */
  draft: () => Record<string, unknown>;
  /** The editor is open, and this person may write. */
  enabled: boolean;
  /** The editor is open; without it, as enabled. Open and not enabled: the right to write is gone meanwhile. */
  open?: boolean;
  /** The text in the editor began from base. false (another saved meanwhile, the merge not taken yet): counted from
   * base it would take every line of the newer revision as deleted, so «Вместе» waits for the merge. */
  fresh?: boolean;
  /** The typed text is in the shared one now: the ordinary draft in the browser keeps this body instead. */
  keepBody?: (body: string) => void;
  /** The service keeps the copy of a shared text (the own amemo). false: the server page, in the browser alone. */
  service?: boolean;
  /** The record is open in reading: its payload as it is now. A text left on this computer is offered there too. */
  reading?: Record<string, unknown>;
  /** Opens the editor of the record, for «Продолжить» and «Вместе» in reading. None: this person may not write. */
  onOpen?: () => void;
}

export interface Together {
  shared: SharedText | null;
  /** The shared text is on the screen: its room opened and holds what was typed in the ordinary editor. Until then
   * the ordinary editor stays, and what is typed there goes in when the room opens (read-11 live-documents-2). */
  showing: boolean;
  /** While the shared text is on the screen: the body the ordinary draft keeps. */
  body: string | null;
  /** The editor puts here how its text is read; null from it: no text on the screen now («Исходник»). */
  typed: RefObject<(() => Typed | null) | null>;
  /** The ordinary editor is on the screen (again): a shared text that waits for it may take its place. */
  settle: () => void;
  /** Changes with every event of the room: the editor and the line read it. */
  tick: number;
  /** Who asks «вместе?», all of them by name: one answer goes to each. */
  question: string | null;
  waiting: boolean;
  /** Who was asked, for «Ждём ответа: Анна». */
  asked: string | null;
  /** «Анна: да»: the yes came, the shared text is opening or waits for the merge. */
  agreed: string | null;
  /** Why «Вместе» did not open (FAILED). */
  failed: string | null;
  apart: string | null;
  /** «Вместе» in the open editor: only while another person edits the record. */
  ask: (() => void) | null;
  /** «Вместе» in reading: the editor opens, and the one who edits is asked. */
  join: (() => void) | null;
  answer: (yes: boolean) => void;
  save: (
    payload: Record<string, unknown>,
    links?: { src: string; dst: string; rel: string }[],
  ) => Promise<"saved" | "same" | "moved" | "old_server" | "failed">;
  leave: () => void;
  /** The text on the screen as «Своя версия» takes it, with this person's fields; none: no shared text here. */
  ownText: (payload: Record<string, unknown>) => OwnText | null;
  /** That own record is made, or «Выйти без записи»: the copy of the shared text goes, and the ordinary editor is on
   * the screen again. */
  dropCopy: () => void;
  refused: string | null;
  /** A shared text left on this computer: «Есть незаписанный текст». */
  unsaved: Kept | null;
  /** «Продолжить»; none for a person who may not write: the text is there to copy or to delete. */
  goOn: (() => void) | null;
  drop: () => void;
}

const id = (record: string) => record.replace(/^(atm|ent):/, "");

/** Why «Вместе» did not open, in the words of the bar (spec «Сейчас», «Слова»). */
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
  const typed = useRef<(() => Typed | null) | null>(null);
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
  // a second press of «Продолжить» before the bar is gone makes no second shared text
  const going = useRef(false);
  // pressed in reading: what the editor does once it is open
  const wants = useRef<"go_on" | "ask" | null>(null);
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
   * a «Продолжить» that did not open. Pressed in reading, «Продолжить» goes on here without a second press. */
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
    const base = now.base?.payload && oneText(now.base.payload);
    const opened = slotText(base, now.slot);
    const text = slotText(now.draft(), now.slot);
    // no editor on the screen yet: the ordinary draft is all there is
    const here = typed.current ? typed.current() : { text, anchor: 0, head: 0, focused: false };
    if (!here) return; // «Исходник» is open: once it closes
    // the room keeps the words of description beside its text: a change of them here has no place in it
    if (partAside(inst.fields) && here.text !== opened) return giveUp("failed");
    shown.current = inst;
    // a room in another language of the body: this text is another field, and goes with the other ones at the save.
    // A record without a text has one only, in the language the room gave it
    const one = inst.slot === now.slot || !anyText(base);
    const own = one ? opened : here.text;
    if (one) {
      const why = inst.carry(opened, here.text);
      if (why) return giveUp(why);
    }
    if (!one && here.text !== opened) inst.beside = { slot: now.slot, text: here.text };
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
      // refused at the door, or the room never opened: the bar says why, the editor stays as it was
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

  // «Ждём ответа» ends by itself: «Вместе» can be pressed again, and a late yes still opens the room
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(false), WAITS);
    return () => clearTimeout(timer);
  }, [waiting]);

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

  // the editor opened: a text left here is offered. The right to write went meanwhile: the shared text stays on the
  // screen, to copy; the right came back: it is offered again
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
    setFailed(null); // the reason of a refused «Продолжить» goes with its text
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

  // «Вместе» pressed in reading: the editor is open now, and the one who edits is asked
  useEffect(() => {
    if (!can || !fresh || wants.current !== "ask") return;
    wants.current = null;
    if (asks.current) asks.current();
    else setFailed("nobody");
  }, [can, fresh]);

  const join =
    reading && i.onOpen && offered && whom && !apart && !unsaved
      ? () => {
          wants.current = "ask";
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
    const body = { ...((asRoom(stored, inst.fields).body as Record<string, unknown> | undefined) ?? {}) };
    // its language is the one it was opened in, whatever the screen speaks now
    const was = onScreen?.text === inst ? onScreen : null;
    const opened = was && slotText(oneText(stored), was.slot);
    if (was && inst.slot !== was.slot && was.body !== opened) body[was.slot] = was.body;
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

  const ownText = (payload: Record<string, unknown>): OwnText | null => {
    const inst = current.current;
    if (!inst || shown.current !== inst) return null;
    return { payload: inst.ownPayload(withBody(inst, payload)), base: inst.base?.id ?? null };
  };

  const dropCopy = () => {
    const inst = current.current;
    if (!inst) return;
    forget(inst);
    leave();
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
    // a question this text cannot take («Вместе» after the merge) is not shown: another one in the editor answers
    question:
      questions.length && i.enabled && (fresh || showing)
        ? [...new Set(questions.map((x) => x.name))].join(", ")
        : null,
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
    ownText,
    dropCopy,
    refused,
    unsaved,
    goOn: crystal && (i.enabled || (reading && i.onOpen)) ? goOn : null,
    drop,
  };
}

/** The live text of a kept draft: its slot of the body, or the only text it holds. */
function draftText(d: Kept): string {
  const body = (d.payload.body ?? {}) as Record<string, unknown>;
  const text = d.slot ? body[d.slot] : Object.values(body).find((v) => typeof v === "string");
  return typeof text === "string" ? text : "";
}

/** «Есть незаписанный текст»: the shared text left on this computer, above the editor and on the record in reading. */
export function UnsavedBar({ together }: { together: Together }) {
  const { t } = useTranslation();
  const { unsaved, failed, goOn, drop } = together;
  const [asking, setAsking] = useState(false);
  if (!unsaved) return null;
  return (
    <div className="recsync together" role="alert">
      <span>{t("live.unsaved")}</span>
      {failed && <span className="muted">{t(FAILED[failed] ?? "live.not_together")}</span>}
      {asking ? (
        <>
          <span>{t("live.delete_ask")}</span>
          <Button size="sm" variant="danger" onPress={drop}>
            {t("live.delete")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setAsking(false)}>
            {t("live.keep")}
          </Button>
        </>
      ) : (
        <>
          {goOn && (
            <Button size="sm" variant="primary" onPress={goOn}>
              {t("live.go_on")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onPress={() => setAsking(true)}>
            {t("live.delete")}
          </Button>
          {(failed || !goOn) && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => void navigator.clipboard?.writeText(draftText(unsaved))}
            >
              {t("live.copy")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** «Борис, Вера: вместе?» in the foot of the editor, at «Записать»: in view however long the text is. Where a left
 * text is offered or the access ended, that comes first. */
export function QuestionBar({ together }: { together: Together }) {
  const { t } = useTranslation();
  const { shared, question, answer, unsaved } = together;
  if (!question || (unsaved && !shared) || shared?.ended) return null;
  return (
    <div className="recsync together" role="alert">
      <span>{t("live.ask", { name: question })}</span>
      <Button size="sm" variant="primary" onPress={() => answer(true)}>
        {t("live.together")}
      </Button>
      <Button size="sm" variant="ghost" onPress={() => answer(false)}>
        {t("live.no")}
      </Button>
    </div>
  );
}

/** The line of «Вместе» above the editor: the waiting, the people, the state of the connection. */
export function TogetherBar({
  together,
  names,
  own,
}: {
  together: Together;
  /** The known names of the records a value of a field refers to. */
  names?: Record<string, string>;
  /** «Своя версия» once the text is over here; none on the server page, where no personal crystal is. */
  own?: OwnAction;
}) {
  const { t, i18n } = useTranslation();
  const { shared, waiting, apart, ask, refused, unsaved, asked, agreed, failed } = together;
  // «Записано: Борис, 14:32» stands a few seconds
  const savedAt = shared?.saved?.at ?? 0;
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!savedAt) return;
    const timer = setTimeout(() => setNow(Date.now()), SAVED_FOR);
    return () => clearTimeout(timer);
  }, [savedAt]);
  if (unsaved && !shared) return <UnsavedBar together={together} />;
  if (shared?.ended) return <Ended together={together} own={own} />;
  if (shared) {
    const there = shared.people.filter((p) => p.n !== shared.you);
    const others = liveLine(there, undefined, false, t("live.someone"));
    let line = "";
    let faces: typeof there = [];
    if (shared.state === "offline") line = t("live.offline");
    else if (shared.state === "joining" && agreed) line = t("live.agreed", { name: agreed });
    else if (others) {
      line = words(others, t);
      faces = others.key === "many" ? there.slice(0, 1) : there;
    }
    const saved = shared.saved && Date.now() - shared.saved.at < SAVED_FOR ? shared.saved : null;
    const news = shared.news;
    const left = shared.left.length + Object.keys(shared.aside).length;
    if (!line && !refused && !saved && !news && !shared.variants && !left) return null;
    return (
      <div className="recsync together" aria-live="polite">
        {line && (
          <span className="together__who">
            {faces.map((p) => (
              <Face key={p.n} {...userOf(p.name, p.color, t("live.someone"))} />
            ))}
            <span>{line}</span>
          </span>
        )}
        {refused === "private" && <span className="muted">{t("live.private")}</span>}
        {refused === "too_large" && <span className="muted">{t("live.too_long")}</span>}
        {refused === "id" && <span className="muted">{t("live.link_by_name")}</span>}
        {saved && (
          <span className="muted">
            {t("live.saved", {
              name: saved.by || t("live.someone"),
              time: new Date(saved.at).toLocaleTimeString(i18n.language, {
                hour: "2-digit",
                minute: "2-digit",
              }),
            })}
          </span>
        )}
        {news && (
          <span className="muted">
            {news === "rebuilt"
              ? t("live.rebuilt")
              : t("live.new_edit", { name: news.name?.trim() || t("live.someone") })}
          </span>
        )}
        {shared.variants > 0 && (
          <span className="muted">{t("live.variants", { count: shared.variants })}</span>
        )}
        {left > 0 && <Left shared={shared} names={names} />}
      </div>
    );
  }
  if (waiting)
    return (
      <div className="recsync together" aria-live="polite">
        <span>{asked ? t("live.waiting", { name: asked }) : t("live.waiting_any")}</span>
      </div>
    );
  if (agreed)
    return (
      <div className="recsync together" aria-live="polite">
        <span>{t("live.agreed", { name: agreed })}</span>
      </div>
    );
  // the reason stays, and «Вместе» can be pressed again: ask() clears it (read-10 live-asks-keys-1)
  if (failed)
    return (
      <div className="recsync together" aria-live="polite">
        <span>{t(FAILED[failed] ?? "live.not_together")}</span>
        {ask && (
          <Button size="sm" variant="ghost" onPress={ask}>
            {t("live.together")}
          </Button>
        )}
      </div>
    );
  if (apart)
    return (
      <div className="recsync together">
        <span>{t("live.apart", { name: apart })}</span>
      </div>
    );
  if (ask)
    return (
      <div className="recsync together">
        <Button size="sm" variant="ghost" onPress={ask}>
          {t("live.together")}
        </Button>
      </div>
    );
  return null;
}

/** «Сохранить своей версией» from the text on the screen; note — a question or a refusal, beside the button. */
export interface OwnAction {
  make: () => void;
  busy: boolean;
  note?: ReactNode;
}

/** «Доступ закрыт, текст у вас», «Дальше вы одни»: the text stays on the screen and in the draft. One press makes an
 * own record of it; to copy it or take it as a file is under ⋯. On the server page there is no own crystal: these two
 * are the buttons there. */
function Ended({ together, own }: { together: Together; own?: OwnAction }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("record.copy_failed"));
  const shared = together.shared;
  if (!shared?.ended) return null;
  const text = shared.text.toString();
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = draftFile(text.split("\n")[0] ?? "");
    a.click();
    URL.revokeObjectURL(url);
  };
  const rest = [
    { id: "copy", label: t("live.copy"), run: () => void copy(text, t("record.copied")) },
    { id: "file", label: t("live.download"), run: download },
  ];
  return (
    <div className="recsync together" role="alert">
      {/* a text that was shared until now: «Вместе не вышло» would not be true of it */}
      <span>
        {t(shared.ended === "not_together" && shared.opened ? "live.alone" : `live.${shared.ended}`)}
      </span>
      {message && <span className="muted">{message}</span>}
      {own ? (
        <>
          <Button size="sm" variant="primary" onPress={own.make} isPending={own.busy} isDisabled={own.busy}>
            {t("live.save_own")}
          </Button>
          <More deeds={rest} />
        </>
      ) : (
        rest.map((d, i) => (
          <Button key={d.id} size="sm" variant={i ? "ghost" : "primary"} onPress={d.run}>
            {d.label}
          </Button>
        ))
      )}
      {own?.note}
    </div>
  );
}
