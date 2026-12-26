// «Вместе» (spec «Сейчас», «Общий редактор»): ask the one who edits the same record, answer a question, and the
// line of the shared text above the editor. The shared text itself is collab.ts, loaded only when a room opens.
// Nothing of a person's text goes to the server before both said «Вместе».
import { Button } from "@heroui/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { draftFile } from "../write/drafts";
import type { SharedText } from "./collab";
import { userOf } from "./cursors";
import { Left } from "./Left";
import { liveStream, useLive } from "./stream";
import "./i18n/load";

/** «Вместе» is on screen (it came last, after the return after a break, the drafts and the end of access). */
export const SHOWN = true;
const RETRY = 5000; // ms: offline, the room is asked again this often
const KEEP = 1000;
const SAVED_FOR = 5000; // ms: «Записано: Борис, 14:32» stands this long
/** The words of a «Вместе» that did not open. */
const FAILED: Record<string, string> = {
  full: "live.full",
  offline: "live.offline",
  other_tab: "live.other_tab",
  failed: "live.not_together",
};
const REBUILD = 1000; // ms between building the editor again and joining the room made again // ms: the draft of this computer follows the text this often

/** The draft of a shared text on this computer (GET/PUT/DELETE /api/v1/live/drafts/{ref}). */
export interface SharedDraft {
  ref: string;
  crystal?: string | null;
  room?: string | null;
  key?: string | null;
  base?: { id: string; n: number } | null;
  payload: Record<string, unknown>;
  slot?: string | null;
  version?: number | null;
  dirty?: boolean | null;
  left?: unknown[] | null;
  at?: string | null;
}

/** The live text of the ordinary editor that needs not go into the room again: the room took it, or showed it here
 * with nothing unsent (read-11 live-documents-0). In the browser, beside the ordinary draft, so a closed tab keeps it. */
const SEEN = (record: string) => `amemo.live.seen:${record}`;
const memory = new Map<string, string>(); // no storage in this browser: for the open page
function loadSeen(record: string): string | null {
  try {
    return window.localStorage.getItem(SEEN(record));
  } catch {
    return memory.get(record) ?? null;
  }
}
function keepSeen(record: string, text: string | null) {
  try {
    if (text === null) window.localStorage.removeItem(SEEN(record));
    else window.localStorage.setItem(SEEN(record), text);
  } catch {
    try {
      window.localStorage.removeItem(SEEN(record)); // full: an older value never stands for this one
    } catch {
      // no storage at all
    }
    if (text === null) memory.delete(record);
    else memory.set(record, text);
  }
}

type Question = { conn: string; name: string | null };
type Base = { id: string; n: number };
/** The revision the text in the editor began from, with its payload: asking, answering, the return after a break,
 * the kept draft and a save alone all count from it, never from a newer revision read meanwhile. */
type From = Base & { payload?: Record<string, unknown> };

export interface TogetherInput {
  crystal: string | undefined;
  record: string; // atm:… or a bare id, local
  base: From | null;
  slot: string;
  /** The draft as it is now: the payload of base with the typed text — the first text of a room, or the text merged
   * after a break. */
  draft: () => Record<string, unknown>;
  enabled: boolean;
  /** The text in the editor began from base. false (another saved meanwhile, the merge not taken yet): a room
   * made from it would take every line of the newer revision as deleted, so «Вместе» waits for the merge. */
  fresh?: boolean;
}

export interface Together {
  shared: SharedText | null;
  /** The shared text is on the screen: its room opened and holds what was typed in the ordinary editor. Until then
   * the ordinary editor stays, and what is typed there goes into the room when it opens (read-11 live-documents-2). */
  showing: boolean;
  /** Changes with every event of the room: the editor and the line read it. */
  tick: number;
  question: Question | null;
  waiting: boolean;
  /** Who was asked, for «Ждём ответа: Анна». */
  asked: string | null;
  /** «Анна: да»: the yes came, the shared text is opening or waits for the merge. */
  agreed: string | null;
  /** Why «Вместе» did not open: full, offline, other_tab or failed. */
  failed: string | null;
  apart: string | null;
  ask: (() => void) | null;
  answer: (yes: boolean) => void;
  save: (
    payload: Record<string, unknown>,
    links?: { src: string; dst: string; rel: string }[],
  ) => Promise<"saved" | "same" | "moved" | "failed">;
  leave: () => void;
  refused: string | null;
  /** A draft of a shared text left on this computer: «Есть незаписанный текст». */
  unsaved: SharedDraft | null;
  goOn: () => void;
  drop: () => void;
}

const id = (record: string) => record.replace(/^(atm|ent):/, "");

/** The live text of the ordinary draft (the editor's text in the browser). */
function typed(i: TogetherInput): string {
  const text = (i.draft().body as Record<string, unknown> | undefined)?.[i.slot];
  return typeof text === "string" ? text : "";
}

/** Why «Вместе» did not open, in the words of the bar (spec «Сейчас», «Слова»). */
export function failure(a: { status: number; code?: string }): string {
  if (a.code === "open_elsewhere") return "other_tab";
  if (a.code === "live_full" || a.code === "room_full") return "full";
  if (a.status === 0 || a.status >= 500) return "offline";
  return "failed";
}

export function useTogether(i: TogetherInput): Together {
  const { t } = useTranslation();
  const [shared, setShared] = useState<SharedText | null>(null);
  const [tick, setTick] = useState(0);
  const [question, setQuestion] = useState<Question | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [apart, setApart] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [agreed, setAgreed] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<SharedDraft | null>(null);
  const key = useRef<{ room: string; key: string } | null>(null);
  const input = useRef(i);
  input.current = i;
  const current = useRef<SharedText | null>(null);
  current.current = shared;
  const version = useSyncExternalStore(liveStream.subscribe, liveStream.getVersion);
  const liveNow = useLive(i.crystal);
  const you = liveNow?.you?.name ?? null;
  const youRef = useRef(you);
  youRef.current = you;
  const crystal = i.crystal;
  const record = id(i.record);
  const can = !!crystal && i.enabled && liveStream.together(crystal);
  const fresh = i.fresh !== false;
  // the shared text whose editor is on the screen (see showing)
  const [onScreen, setOnScreen] = useState<SharedText | null>(null);
  const shownRef = useRef<SharedText | null>(null);
  // a share of the ordinary text is on its way for this shared text: its room.open waits for the answer
  const giving = useRef<SharedText | null>(null);
  // a second press of «Продолжить» before the bar is gone makes no second shared text
  const going = useRef(false);
  // the room opened: the shared editor takes the place of the ordinary one only when the room holds what was typed
  // there; text typed since it was last given goes in first by room.resume, merged, never put in place of the room's
  const settle = useRef<(inst: SharedText) => void>(() => {});
  settle.current = (inst) => {
    if (current.current !== inst || shownRef.current === inst || giving.current === inst) return;
    if (!inst.opened || inst.state !== "open" || inst.entering) return;
    const now = typed(input.current);
    const seen = loadSeen(record);
    if (seen === null || seen === now) {
      shownRef.current = inst;
      setOnScreen(inst);
      return;
    }
    giving.current = inst;
    const payload = input.current.draft();
    // in the room's slot; the other slots of the body stay as the editor opened them
    const body = { ...((payload.body as Record<string, unknown> | undefined) ?? {}) };
    const opened = (input.current.base?.payload?.body ?? {}) as Record<string, unknown>;
    if (input.current.slot !== inst.slot) {
      if (input.current.slot in opened) body[input.current.slot] = opened[input.current.slot];
      else delete body[input.current.slot];
    }
    body[inst.slot] = now;
    const share = {
      // from the revision the ordinary editor began from: a line of a newer one it lacks is not taken as deleted
      base: input.current.base?.id ?? inst.base?.id ?? "",
      payload: { ...payload, body },
      slot: inst.slot,
      client: inst.doc.clientID,
    };
    void inst.o.post({ type: "room.resume", record, key: inst.o.key, share }).then((back) => {
      giving.current = null;
      if (back.ok) {
        keepSeen(record, now);
        if (typeof back.json?.room === "string") inst.o.room = back.json.room;
        settle.current(inst);
      } else if (back.status === 0 || back.status >= 500) {
        // asked again with the room (join, then this again), as after any break; the text stays in the editor
        inst.state = "offline";
        setTick((n) => n + 1);
      } else if (current.current === inst) {
        // refused (a private mark, the length, the key): the room goes, the ordinary editor keeps the text
        inst.leave();
        setShared(null);
        setFailed(failure(back));
      }
    });
  };

  const make = useCallback(
    async (room: string, roomKey: string) => {
      const { SharedText } = await import("./collab");
      const me = userOf(youRef.current, 0, t("live.someone"));
      const inst: SharedText = new SharedText({
        crystal: crystal ?? "",
        record,
        room,
        key: roomKey,
        me,
        post: (body) => liveStream.room(crystal ?? "", body),
        share: () => ({
          base: input.current.base?.id ?? "",
          payload: input.current.draft(),
          slot: input.current.slot,
        }),
        from: () => input.current.base?.payload,
        onChange: () => {
          // the room's id can change (room.open of a room made again): the draft and the save follow it
          if (current.current === inst) key.current = { room: inst.o.room, key: inst.o.key };
          // on the screen, all taken: the room holds this text, and the ordinary draft follows it
          if (shownRef.current === inst && inst.state === "open" && !inst.dirty)
            keepSeen(record, inst.text.toString());
          settle.current(inst);
          setTick((n) => n + 1);
        },
        onGiven: (text) => keepSeen(record, text),
        onRefused: (code) => setRefused(code),
        // the room was made again (a restart, a closed room): its new id, after a pause, so a refusal never loops
        onRebuild: (again) => {
          setTimeout(() => {
            void make(again, roomKey).then((next) => {
              setShared(next);
              void next.enter("join");
            });
          }, REBUILD);
        },
      });
      key.current = { room, key: roomKey };
      current.current = inst; // a room.open that comes before the next render reaches it
      return inst;
    },
    [crystal, record, t],
  );

  // a yes that came while the text was not fresh: entered once the merge is taken (read-6 live-moved-2)
  const later = useRef<{ room: string; key: string } | null>(null);
  const enterRoom = useCallback(
    (room: string, roomKey: string) =>
      void make(room, roomKey).then(async (inst) => {
        setShared(inst);
        setFailed(null); // an old refusal never comes back after this text is closed
        await inst.enter("resume");
        setAgreed(null);
        // refused at the door (another tab, no place, any other refusal but the end of access, which has its own
        // line): the bar says why in a few words, the editor stays as it was
        const why = inst.refusal ? failure(inst.refusal) : null;
        const door =
          why === "full" || why === "other_tab" || (inst.state === "closed" && inst.ended === "closed");
        if (!inst.opened && why && door) {
          setFailed(why);
          inst.leave();
          setShared(null);
        }
      }),
    [make],
  );

  // the events of shared texts for this record
  useEffect(() => {
    if (!crystal) return;
    return liveStream.onRoom((event, data) => {
      const same = id(String(data.record ?? "")) === record;
      if (event === "ask" && same) {
        const from = data.from as { name?: string | null } | undefined;
        setQuestion({ conn: String(data.conn ?? ""), name: from?.name ?? null });
      } else if (event === "answer" && same) {
        setWaiting(false);
        const from = data.from as { name?: string | null } | undefined;
        if (data.yes === true && typeof data.room === "string" && typeof data.key === "string") {
          setAgreed(from?.name ?? t("live.someone"));
          // a text begun on an older revision than its base would take every newer line as deleted: it waits
          if (input.current.fresh === false) later.current = { room: data.room, key: data.key };
          else enterRoom(data.room, data.key);
        } else setApart(from?.name ?? t("live.someone"));
      } else if (current.current && (data.room === key.current?.room || same)) {
        current.current.receive(event, data);
      }
    });
  }, [crystal, record, enterRoom, t]);

  useEffect(() => {
    const wait = later.current;
    if (!fresh || !wait || shared) return;
    later.current = null;
    enterRoom(wait.room, wait.key);
  }, [fresh, shared, enterRoom]);

  // back after a break: the stream is open again, or every few seconds while offline
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick (a failed try) and version (the stream) ask again
  useEffect(() => {
    const inst = shared;
    if (inst?.state !== "offline" || !crystal) return;
    const timer = setTimeout(
      () => void inst.enter(inst.retryMode()),
      liveStream.get(crystal)?.open ? 1000 : RETRY,
    );
    return () => clearTimeout(timer);
  }, [shared, tick, version, crystal]);

  // leaving the page: the room is told; the text stays in the draft of this computer
  useEffect(() => () => current.current?.leave(), []);

  // the draft of this computer: a closed tab, a lost connection or a restart do not lose a letter
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is every change of the shared text
  useEffect(() => {
    const inst = shared;
    if (!inst || !key.current?.room || !inst.keepable()) return;
    const timer = setTimeout(() => {
      // saved and left meanwhile: the text is written, nothing is kept again (read-6 live-moved-3)
      if (current.current !== inst || inst.state === "closed") return;
      // the room's base and text (read-8 live-witness-1); from an older server, the editor's start and its draft
      const room = inst.roomShare();
      const start = input.current.base ? { id: input.current.base.id, n: input.current.base.n } : null;
      const body: SharedDraft = {
        ref: record,
        crystal: crystal ?? null,
        room: key.current?.room ?? null,
        key: key.current?.key ?? null,
        base: room && inst.base ? { id: room.base, n: inst.base.n } : start,
        payload: room?.payload ?? inst.payload({ payload: input.current.draft() }),
        slot: inst.slot,
        version: inst.version,
        dirty: inst.dirty,
        left: inst.left,
        at: new Date().toISOString(),
      };
      // a refused keeping (no service, a private mark): the text is still in the editor and in the browser
      void api
        .PUT("/live/drafts/{ref}", { params: { path: { ref: record } }, body: body as never })
        .catch(() => undefined);
    }, KEEP);
    return () => clearTimeout(timer);
  }, [shared, tick, record, crystal]);

  // a draft left here before: offered once the editor opens
  useEffect(() => {
    if (!i.enabled || shared) return;
    let gone = false;
    void api
      .GET("/live/drafts/{ref}", { params: { path: { ref: record } } })
      .then(({ data }) => {
        if (gone || !data || typeof data !== "object") return;
        // the text of the ordinary editor now is in the room or the draft, unless known otherwise: taken once, never
        // again after a refused «Продолжить», so what is typed after it still goes in (read-11 live-documents-0)
        if (loadSeen(record) === null) keepSeen(record, typed(input.current));
        going.current = false;
        setUnsaved(data as unknown as SharedDraft);
      })
      .catch(() => undefined); // 404: no unsaved shared text here
    return () => {
      gone = true;
    };
  }, [i.enabled, record, shared]);

  const goOn = () => {
    const d = unsaved;
    if (going.current) return;
    setUnsaved(null);
    setFailed(null);
    if (!d?.room || !d.key) return;
    going.current = true;
    const saved = { payload: d.payload, slot: d.slot ?? input.current.slot };
    void make(d.room, d.key).then(async (inst) => {
      // the text of the draft is merged on the server, never put in place of the room's; it is the kept draft, not
      // the ordinary text, so what was typed in the ordinary editor goes in when the room opened (settle)
      inst.o.share = () => ({ base: d.base?.id ?? input.current.base?.id ?? "", ...saved });
      inst.o.onGiven = undefined;
      // the ordinary editor stays on the screen until the room opened (showing): its letters are never lost
      setShared(inst);
      // a draft with nothing unsent is an older copy of the room's own text: a live room is joined, so it is never
      // merged in again (read-10 live-asks-keys-0); no room, and the join falls back to room.resume with the draft
      await inst.enter(d.dirty === false ? "join" : "resume");
      // refused (another tab, another key, no connection, an older server): the ordinary editor comes back and the
      // draft is offered again with the reason, never an empty shared text (read-10 live-asks-keys-2)
      if (!inst.opened && inst.refusal && (inst.state === "closed" || inst.state === "offline")) {
        setFailed(failure(inst.refusal));
        inst.leave();
        setShared(null);
        going.current = false;
        setUnsaved(d); // its file is untouched: a document the room never opened is not kept
      }
    });
  };

  const drop = () => {
    setUnsaved(null);
    keepSeen(record, null);
    setFailed(null); // the reason of a refused «Продолжить» goes with its draft
    void api.DELETE("/live/drafts/{ref}", { params: { path: { ref: record } } }).catch(() => undefined);
  };

  const ask =
    can && fresh && !shared && !waiting
      ? () => {
          setApart(null);
          setFailed(null);
          setWaiting(true);
          const first = (liveNow?.editing?.[record] ?? []).find((p) => p.uid !== liveNow?.you?.uid);
          setAsked(first?.name?.trim() || null);
          void liveStream.room(crystal ?? "", { type: "ask", record }).then((a) => {
            if (a.ok) return;
            setWaiting(false);
            setFailed(failure(a));
          });
        }
      : null;

  const answer = (yes: boolean) => {
    const q = question;
    setQuestion(null);
    if (!q || !crystal) return;
    if (!yes) {
      void liveStream.room(crystal, { type: "answer", record, to: q.conn, yes: false });
      return;
    }
    const open = current.current;
    if (open && open.state !== "closed") {
      // already in the room: a yes only lets the third one in; this text stays, whatever the answer (another
      // member may have let her in first: 409 no_question changes nothing here)
      void liveStream.room(crystal, { type: "answer", record, to: q.conn, yes: true });
      return;
    }
    if (!input.current.fresh && input.current.fresh !== undefined) return; // after the merge only
    // the first yes makes the room from this draft: the server opens it to this stream (room.open)
    void make("", "").then(async (inst) => {
      setShared(inst);
      setFailed(null);
      const text = typed(input.current);
      giving.current = inst; // its room.open comes before this answer: the room is shown once it is here
      const a = await liveStream.room(crystal, {
        type: "answer",
        record,
        to: q.conn,
        yes: true,
        share: {
          base: input.current.base?.id ?? "",
          payload: input.current.draft(),
          slot: input.current.slot,
          client: inst.doc.clientID,
        },
      });
      if (giving.current === inst) giving.current = null;
      if (a.ok && a.json && typeof a.json.room === "string" && typeof a.json.key === "string") {
        key.current = { room: a.json.room, key: a.json.key };
        Object.assign(inst.o, { room: a.json.room, key: a.json.key });
        keepSeen(record, text);
        settle.current(inst);
      } else {
        inst.leave();
        setShared(null);
        setFailed(failure(a));
      }
    });
  };

  // the [[links]] of the text go with it, resolved by name here, as in a plain save: the text holds names only
  const save = async (
    payload: Record<string, unknown>,
    links: { src: string; dst: string; rel: string }[] = [],
  ) => {
    const inst = current.current;
    const room = key.current?.room;
    if (!inst || !room) return "failed" as const;
    // the editor wrote the live text into the slot of its own language: the text goes only as the room's slot, and
    // the body otherwise stays as the editor opened it (read-8 live-witness-0)
    const opened = input.current.base?.payload;
    const own = { ...payload };
    if (opened && opened.body !== undefined) own.body = opened.body;
    else if (opened) delete own.body;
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
    const done = (sent: Sent) => {
      const no = refusal(sent);
      if (no) return no.status === 409 ? ("moved" as const) : ("failed" as const);
      // saved: this editor leaves the room first, so no later event keeps the written text again as unsaved
      // (read-6 live-moved-3); then the draft of this computer goes (the service applies the same rule)
      leave();
      keepSeen(record, null);
      void api.DELETE("/live/drafts/{ref}", { params: { path: { ref: record } } }).catch(() => undefined);
      return (sent as { data?: { same?: string } }).data?.same === "main"
        ? ("same" as const)
        : ("saved" as const);
    };
    // a plain edit from the room's base, without a signature (room): a field the room never takes, or the text
    // moved under the save twice. Its payload is the room's with only this person's changes over it, so it holds
    // everything up to the room's base; the server's check of the revision stops it if another saved meanwhile.
    // A server that offers together_alone takes the room version it was frozen at: it writes that text and merges the
    // revision into the room from it, so a line typed meanwhile is not doubled (read-8 live-witness-2)
    const alone = async () => {
      let version: number | null = null;
      if (liveStream.get(crystal ?? "")?.features?.includes("together_alone")) {
        const frozen = await inst.freeze();
        if (!frozen.ok || typeof frozen.json?.version !== "number") return "failed" as const;
        version = frozen.json.version;
      }
      return done(
        await submit({
          target: "atom",
          record_id: record,
          payload: inst.alonePayload(own),
          ...(inst.baseN ? { base_revision: inst.baseN } : {}),
          room,
          ...(version !== null ? { room_version: version } : {}),
        }),
      );
    };
    // the title, tags and properties changed here go into the room first: the frozen version holds them
    const fields = await inst.putFields(own);
    if (fields === "moved") return "moved" as const;
    if (fields === "plain") return alone();
    for (let tries = 0; tries < 2; tries++) {
      const frozen = await inst.freeze();
      if (!frozen.ok || typeof frozen.json?.version !== "number") return "failed" as const;
      const sent = await submit({
        target: "atom",
        record_id: record,
        payload: inst.roomPayload(), // the room's fields and text: what the other one changed stays
        together: { room, version: frozen.json.version },
      });
      const no = refusal(sent);
      if (!(no?.status === 409 && no.code === "room_text")) return done(sent);
    }
    return alone();
  };

  const leave = () => {
    current.current?.leave();
    setShared(null);
    key.current = null;
  };

  // a question this text cannot take («Вместе» after the merge) is not shown: another one in the editor answers
  const shown = question && (fresh || (shared && shared.state !== "closed")) ? question : null;
  return {
    shared,
    showing: !!shared && onScreen === shared,
    tick,
    question: shown,
    waiting,
    asked,
    agreed,
    failed,
    apart,
    ask,
    answer,
    save,
    leave,
    refused,
    unsaved,
    goOn,
    drop,
  };
}

/** The live text of a kept draft: its slot of the body, or the only text it holds. */
function draftText(d: SharedDraft): string {
  const body = (d.payload.body ?? {}) as Record<string, unknown>;
  const text = d.slot ? body[d.slot] : Object.values(body).find((v) => typeof v === "string");
  return typeof text === "string" ? text : "";
}

/** The line of «Вместе» above the editor: the question, the waiting, the people, the state of the connection. */
export function TogetherBar({ together }: { together: Together }) {
  const { t, i18n } = useTranslation();
  const { shared, question, waiting, apart, ask, answer, refused, unsaved, asked, agreed, failed } = together;
  const [asking, setAsking] = useState(false);
  // «Записано: Борис, 14:32» stands a few seconds
  const savedAt = shared?.saved?.at ?? 0;
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!savedAt) return;
    const timer = setTimeout(() => setNow(Date.now()), SAVED_FOR);
    return () => clearTimeout(timer);
  }, [savedAt]);
  if (unsaved && !shared)
    return (
      <div className="recsync together" role="alert">
        <span>{t("live.unsaved")}</span>
        {failed && <span className="muted">{t(FAILED[failed] ?? "live.not_together")}</span>}
        {asking ? (
          <>
            <span>{t("live.delete_ask")}</span>
            <Button size="sm" variant="danger" onPress={together.drop}>
              {t("live.delete")}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => setAsking(false)}>
              {t("live.keep")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="primary" onPress={together.goOn}>
              {t("live.go_on")}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => setAsking(true)}>
              {t("live.delete")}
            </Button>
            {failed && (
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
  if (shared?.ended) return <Ended together={together} />;
  if (question)
    return (
      <div className="recsync together" role="alert">
        <span>{t("live.ask", { name: question.name || t("live.someone") })}</span>
        <Button size="sm" variant="primary" onPress={() => answer(true)}>
          {t("live.together")}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => answer(false)}>
          {t("live.no")}
        </Button>
      </div>
    );
  if (shared) {
    const others = shared.people.filter((p) => p.n !== shared.you);
    const line =
      shared.state === "offline"
        ? t("live.offline")
        : shared.state === "closed"
          ? t("live.alone")
          : shared.state === "joining" && agreed
            ? t("live.agreed", { name: agreed })
            : others.map((p) => p.name || t("live.someone")).join(", ");
    const saved = shared.saved && Date.now() - shared.saved.at < SAVED_FOR ? shared.saved : null;
    return (
      <div className="recsync together" aria-live="polite">
        <span>{line}</span>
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
        {shared.variants > 0 && (
          <span className="muted">{t("live.variants", { count: shared.variants })}</span>
        )}
        {shared.left.length > 0 && <Left left={shared.left} />}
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

/** «Доступ закрыт, текст здесь»: the text stays on the screen and in the draft; copy it or take it as a file. */
function Ended({ together }: { together: Together }) {
  const { t } = useTranslation();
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
  return (
    <div className="recsync together" role="alert">
      <span>{t(`live.${shared.ended}`)}</span>
      <Button size="sm" variant="ghost" onPress={() => void navigator.clipboard?.writeText(text)}>
        {t("live.copy")}
      </Button>
      <Button size="sm" variant="ghost" onPress={download}>
        {t("live.download")}
      </Button>
    </div>
  );
}
