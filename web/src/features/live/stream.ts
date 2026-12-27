// The stream of who edits (spec «Сейчас», «Канал»): one per tab, for the crystals the tab shows. The app reads it
// with fetch, not EventSource (the server page sends its token in a header). On the own amemo the service holds
// the server's stream and the events carry `crystal` and local record ids; on the server page the browser talks to
// the server itself (hello carries `conn`, ids are the server's own).
//
// Nothing about reading goes out: opening a record sends nothing. The pencil sends the id of the record and on
// (mark), never its text. A crystal kept in brief, a disconnected one and a server without live answer hello with
// live false, and the app shows nothing for them. A stream that does not open (503: four tabs, a server that starts)
// is replaced by a read of /live/editing every 10 s while the record is open, and asked for again every 30 s. A
// stream refused with 401 or 403 is asked for again only after another sign-in.
import { useEffect, useSyncExternalStore } from "react";
import { auth, authHeaders } from "../../api/auth";
import type { LivePerson } from "./state";

export interface CrystalLive {
  live: boolean;
  /** The stream to the server is open now (else the app reads /live/editing). */
  open: boolean;
  you?: { uid: string; name: string | null; device?: string | null };
  editing: Record<string, LivePerson[]>;
  /** What the server offers beyond the channel (together: the shared text). */
  features?: string[];
  /** How many times its stream opened: with a new one the server has taken this tab out of its shared texts. */
  hellos?: number;
}

export type RoomListener = (event: string, data: Record<string, unknown>) => void;
export interface RoomAnswer {
  ok: boolean;
  status: number;
  json: Record<string, unknown> | null;
  code?: string;
}

const RETRY = [1000, 2000, 4000, 8000, 15000];
const POLL = 10_000;
const STREAM_AGAIN = 3; // every third read of the list the stream is asked for again
const BEAT = 30_000;
const HIDDEN = 60_000;
const SERVER = "*"; // the crystal key of the server page: one crystal, no crystal field
const base = () => `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1`;

type Listener = () => void;

class LiveStream {
  private wanted = new Map<string, number>();
  private state = new Map<string, CrystalLive>();
  private listeners = new Set<Listener>();
  private abort: AbortController | null = null;
  private tab: string | null = null;
  private conn: string | null = null;
  private direct = false; // the server page: this tab holds the stream of the server itself
  private denied: number | null = null; // the server page: 401 or 403 for its stream, the access is closed
  private signedIn = auth.generation();
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private poller: ReturnType<typeof setInterval> | null = null;
  private beater: ReturnType<typeof setInterval> | null = null;
  private hiddenSince: number | null = null;
  private marks = new Set<string>(); // `${crystal}\n${record}`
  private rooms = new Set<RoomListener>();
  private version = 0;
  private snapshot = 0;
  private opened = "";

  constructor() {
    // another sign-in: the stream of the old one says nothing about it
    auth.subscribe(() => {
      if (this.signedIn === auth.generation()) return;
      this.signedIn = auth.generation();
      this.denied = null;
      this.reopen(true);
    });
  }

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = () => this.snapshot;

  private emit() {
    this.snapshot = ++this.version;
    for (const l of this.listeners) l();
  }

  get(crystal: string): CrystalLive | undefined {
    return this.state.get(crystal) ?? this.state.get(SERVER);
  }

  want(crystal: string): () => void {
    this.wanted.set(crystal, (this.wanted.get(crystal) ?? 0) + 1);
    this.schedule();
    return () => {
      const n = (this.wanted.get(crystal) ?? 1) - 1;
      if (n <= 0) this.wanted.delete(crystal);
      else this.wanted.set(crystal, n);
      this.schedule();
    };
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.reopen(), 200);
  }

  private key() {
    return [...this.wanted.keys()].sort().join(",");
  }

  private stopBeat() {
    if (this.beater) clearInterval(this.beater);
    this.beater = null;
  }

  /** The server page talks to the hub itself: a beat every 30 s, or the server drops the stream after 90 s. */
  private startBeat() {
    this.stopBeat();
    this.beater = setInterval(() => {
      if (!this.conn) return;
      void globalThis
        .fetch(`${base()}/live`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          credentials: "same-origin",
          body: JSON.stringify({ conn: this.conn, type: "beat" }),
        })
        .catch(() => undefined);
    }, BEAT);
  }

  private close() {
    this.stopBeat();
    this.abort?.abort();
    this.abort = null;
    this.conn = null; // its stream is gone: a message with it would be refused
    this.opened = "";
    if (this.poller) clearInterval(this.poller);
    this.poller = null;
  }

  private reopen(force = false) {
    const key = this.key();
    if (!force && key === this.opened && (this.abort || this.poller)) return;
    this.close();
    if (!key || this.hiddenSince !== null) return;
    this.opened = key;
    void this.read(key);
  }

  private async read(key: string) {
    const abort = new AbortController();
    this.abort = abort;
    const params = new URLSearchParams();
    for (const c of key.split(",")) params.append("crystal", c);
    let response: Response;
    try {
      response = await globalThis.fetch(`${base()}/live?${params}`, {
        headers: { Accept: "text/event-stream", ...authHeaders() },
        credentials: "same-origin",
        signal: abort.signal,
      });
    } catch {
      if (!abort.signal.aborted) this.retry(key);
      return;
    }
    if (response.status === 503) {
      this.poll(key);
      return;
    }
    if (response.status >= 500 || response.status === 429) {
      // a proxy whose server starts; too many streams of this person: the old ones end within 90 s
      if (!abort.signal.aborted) this.retry(key);
      return;
    }
    if (!response.ok || !response.body) {
      // 403, 404: no channel here (an old service, a model): nothing to show, nothing to ask again
      if (abort !== this.abort) return; // of another sign-in
      this.abort = null;
      if (response.status === 401 || response.status === 403) this.denied = response.status;
      return;
    }
    this.tries = 0;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let event = "message";
    let data: string[] = [];
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at).replace(/\r$/, "");
          buffer = buffer.slice(at + 1);
          if (line === "") {
            if (data.length) this.handle(event, data.join("\n"));
            event = "message";
            data = [];
          } else if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
      }
    } catch {
      // aborted or broken: below
    }
    if (!abort.signal.aborted) this.retry(key);
  }

  private retry(key: string) {
    this.stopBeat();
    this.abort = null;
    this.conn = null;
    for (const s of this.state.values()) s.open = false;
    this.emit();
    const wait = RETRY[Math.min(this.tries, RETRY.length - 1)] ?? POLL;
    this.tries += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.key() === key) this.reopen(true);
    }, wait);
  }

  private poll(key: string) {
    this.abort = null;
    const once = async () => {
      for (const crystal of key.split(",")) {
        try {
          const r = await globalThis.fetch(`${base()}/live/editing?crystal=${encodeURIComponent(crystal)}`, {
            headers: { Accept: "application/json", ...authHeaders() },
            credentials: "same-origin",
          });
          if (!r.ok) continue;
          const body = (await r.json()) as { editing?: { record: string; people: LivePerson[] }[] };
          const editing: Record<string, LivePerson[]> = {};
          for (const row of body.editing ?? []) editing[row.record] = row.people;
          if (this.direct && this.conn) return; // the stream opened meanwhile, and says it itself
          const was = this.get(crystal);
          this.state.set(crystal, { live: true, open: false, you: was?.you, editing, hellos: was?.hellos });
        } catch {
          // no connection: the next turn
        }
      }
      this.emit();
    };
    void once();
    let reads = 0;
    this.poller = setInterval(() => {
      reads += 1;
      if (reads % STREAM_AGAIN) void once();
      else this.reopen(true);
    }, POLL);
  }

  private handle(event: string, raw: string) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (event === "tab") {
      this.tab = typeof data.tab === "string" ? data.tab : null;
      return;
    }
    const crystal = typeof data.crystal === "string" ? data.crystal : SERVER;
    if (event === "ask" || event === "answer" || event.startsWith("room.")) {
      // the shared text («Общий текст»): to the editors that listen, never kept here
      for (const l of this.rooms) l(event, { ...data, crystal });
      return;
    }
    if (event === "hello") {
      if (typeof data.conn === "string") {
        // the server page: the stream of the server itself
        if (data.format !== "amem.live/1") return;
        this.conn = data.conn;
        this.direct = true;
        this.denied = null;
        // what was read while the stream was closed lies under the id of the crystal, and would hide this one
        for (const other of [...this.state.keys()]) if (other !== SERVER) this.state.delete(other);
        this.startBeat();
      }
      const editing: Record<string, LivePerson[]> = {};
      for (const row of (data.editing as { record: string; people: LivePerson[] }[] | undefined) ?? [])
        editing[row.record] = row.people;
      const opened = data.live !== false && data.open !== false;
      this.state.set(crystal, {
        live: data.live !== false,
        open: data.open !== false,
        you: data.you as CrystalLive["you"],
        editing,
        hellos: (this.state.get(crystal)?.hellos ?? 0) + (opened ? 1 : 0),
        features: Array.isArray(data.features)
          ? (data.features as unknown[]).filter((f): f is string => typeof f === "string")
          : undefined,
      });
      for (const mark of this.marks) {
        const [c = "", record = ""] = mark.split("\n");
        if (c === crystal || crystal === SERVER) void this.send(c, record, true);
      }
    } else if (event === "editing") {
      const s = this.state.get(crystal);
      const record = String(data.record ?? "");
      if (!s || !record) return;
      const people = (data.people as LivePerson[] | undefined) ?? [];
      const editing = { ...s.editing };
      if (people.length) editing[record] = people;
      else delete editing[record];
      this.state.set(crystal, { ...s, editing });
    } else if (event === "end") {
      const s = this.state.get(crystal);
      if (s) this.state.set(crystal, { ...s, live: false, editing: {} });
    } else return;
    this.emit();
  }

  private async send(crystal: string, record: string, on: boolean) {
    if (this.direct && !this.conn) return; // the mark goes again with the next hello
    const body = this.conn
      ? { conn: this.conn, type: "editing", record, on }
      : { crystal, tab: this.tab, type: "editing", record, on };
    try {
      await globalThis.fetch(`${base()}/live`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
    } catch {
      // no connection: the mark goes again with the next hello
    }
  }

  /** The events of shared texts (ask, answer, room.*), as they come. */
  onRoom(l: RoomListener) {
    this.rooms.add(l);
    return () => {
      this.rooms.delete(l);
    };
  }

  /** Whether the server of this crystal offers the shared text (feature together). */
  together(crystal: string) {
    const s = this.get(crystal);
    return !!s?.live && !!s.features?.includes("together");
  }

  /** A message of a shared text to the server of the crystal: the answer (JSON or status) or a refusal. */
  async room(crystal: string, body: Record<string, unknown>): Promise<RoomAnswer> {
    if (this.direct && !this.conn)
      return this.denied
        ? { ok: false, status: this.denied, json: null }
        : { ok: false, status: 0, json: null, code: "offline" };
    const sent = this.conn ? { conn: this.conn, ...body } : { crystal, tab: this.tab, ...body };
    try {
      const r = await globalThis.fetch(`${base()}/live`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        credentials: "same-origin",
        body: JSON.stringify(sent),
      });
      const json =
        r.status === 204 ? null : ((await r.json().catch(() => null)) as Record<string, unknown> | null);
      return {
        ok: r.ok,
        status: r.status,
        json,
        code: typeof json?.code === "string" ? json.code : undefined,
      };
    } catch {
      return { ok: false, status: 0, json: null, code: "offline" };
    }
  }

  /** The pencil: «I edit this record» (on) or «I stopped» (off). Only the id goes out. */
  mark(crystal: string, record: string, on: boolean) {
    const key = `${crystal}\n${record}`;
    if (on === this.marks.has(key)) return;
    if (on) this.marks.add(key);
    else this.marks.delete(key);
    const s = this.get(crystal);
    if (s?.live) void this.send(crystal, record, on);
  }

  /** The tab hidden for a minute without an editor open: the stream closes; visible again: it opens. */
  visibility(hidden: boolean) {
    if (hidden) {
      this.hiddenSince = Date.now();
      setTimeout(() => {
        if (this.hiddenSince !== null && Date.now() - this.hiddenSince >= HIDDEN && this.marks.size === 0)
          this.close();
      }, HIDDEN);
    } else {
      this.hiddenSince = null;
      this.reopen();
    }
  }
}

export const liveStream = new LiveStream();

if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => liveStream.visibility(document.hidden));

/** Who edits records of this crystal, from the stream of the tab; undefined while nothing is known. */
export function useLive(crystal: string | undefined): CrystalLive | undefined {
  useEffect(() => (crystal ? liveStream.want(crystal) : undefined), [crystal]);
  useSyncExternalStore(liveStream.subscribe, liveStream.getVersion);
  return crystal ? liveStream.get(crystal) : undefined;
}

const IDLE = 10 * 60_000;

/** The pencil of a cloud record: on while the editor is open, off after 10 minutes without typing, on again with the
 * next key. Nothing else goes out. */
export function useEditingMark(crystal: string | undefined, record: string, active: boolean) {
  useEffect(() => {
    if (!crystal || !active) return;
    const id = record.replace(/^(atm|ent):/, "");
    let idle: ReturnType<typeof setTimeout>;
    const on = () => {
      liveStream.mark(crystal, id, true);
      clearTimeout(idle);
      idle = setTimeout(() => liveStream.mark(crystal, id, false), IDLE);
    };
    on();
    window.addEventListener("keydown", on, true);
    return () => {
      window.removeEventListener("keydown", on, true);
      clearTimeout(idle);
      liveStream.mark(crystal, id, false);
    };
  }, [crystal, record, active]);
}
