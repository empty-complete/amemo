// The questions on their way, the files that wait in a field and which talk is open. All of it outlives the panel: it
// can be closed while he works, and no word is lost. What the service has told about (ChatHistory) wins over this.
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { refreshAfterMerge } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { newNoteFolder } from "../../app/shell/folderTree";
import {
  bindNewThread,
  draft,
  draftKey,
  type Mention,
  returnSelected,
  tellUnsent,
  updateDraft,
} from "../chat/context";
import { type Chip, discard, FILE_ERRORS, prepare, type Receipt, upload } from "../chat/files";
import { readyAnswer, rememberRetry } from "../chat/results";
import { WRITTEN } from "../write/useSubmit";
import { comes } from "./cards";

type Turn = components["schemas"]["ChatTurn"];
export type History = components["schemas"]["ChatHistory"];

/** Who asks whom: the person of this page, the keys of their queries, the client and model that answer. */
export type To = { owner: string; scope: readonly unknown[]; profile: string; pictures: boolean };

export type Sent = {
  /** The client key: the service answers it once, however often it comes. */
  id: string;
  owner: string;
  /** null — a new talk: the service names it with its first question. */
  thread: string | null;
  room: number;
  text: string;
  at: string;
  files: readonly Chip[];
  /** The pictures went with the question before it already. */
  repeated?: boolean;
  /** The records it is about, the words selected in the open one, and whether its words are a note as they stand. */
  seen?: readonly string[];
  selected?: string;
  write?: boolean;
  /** The records named in its words, for the field it may go back to. */
  named?: readonly Mention[];
  state: "sending" | "failed" | "stopped";
  /** Its request is out: from here on the service knows it. */
  posted?: boolean;
  /** Asked for the first time: when it does not even begin, its words go back into the field. */
  fresh: boolean;
  error?: unknown;
};

export const SLOT = "linker";
export const historyKey = (scope: readonly unknown[], thread: string) => [
  "owner-chat",
  ...scope,
  SLOT,
  thread,
];
export const threadsKey = (scope: readonly unknown[]) => ["chat-threads", ...scope, SLOT];

type Talk = { thread: string | null; room: number };
const talks = new Map<string, Talk>();
/** The talk the panel shows now: an answer that comes there is seen. */
const shown = new Map<string, string | null>();
let sent: readonly Sent[] = [];
const waiting = new Map<string, readonly Chip[]>();
/** Pictures of this window: the service keeps none, so they are seen and asked about again only while it is open. */
const previews = new Map<string, Chip>();
const KEPT = 20;
/** As many records as the service reads with a question. */
export const SEEN = 12;
/** Asked from this window: its answer comes to it. */
const mine = new Set<string>();
export const isMine = (id: string) => mine.has(id);
/** The last pictures of a talk: a question without files of its own is about them too. */
const lastPictures = new Map<string, readonly Chip[]>();
/** The records a question was about and the words selected in the open one: asked once more, it is about the same. */
const abouts = new Map<string, Pick<Ask, "seen" | "selected">>();
export const aboutOf = (id: string) => abouts.get(id);
/** Which client and model a question went to: a limit is the limit of that account, not of the one chosen since. */
const asked = new Map<string, string>();
export const askedOf = (id: string) => asked.get(id);
/** Fields whose question stayed there because he answers another one. */
const refused = new Set<string>();
/** Talks that are being deleted: hidden at once, the service is asked when the time to undo is over. */
let gone: ReadonlySet<string> = new Set();

const none: readonly Chip[] = [];
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
};
const emit = () => {
  for (const fn of subs) fn();
};
let generation = auth.generation();
auth.subscribe(() => {
  if (generation === auth.generation()) return;
  generation = auth.generation();
  talks.clear();
  shown.clear();
  waiting.clear();
  previews.clear();
  abouts.clear();
  asked.clear();
  refused.clear();
  lastPictures.clear();
  gone = new Set();
  sent = [];
  emit();
});

export const useTalk = (owner: string) => useSyncExternalStore(subscribe, () => talks.get(owner));
/** Where a question of this talk goes now. */
const roomOf = (owner: string) => talks.get(owner)?.room ?? 0;
export const useSent = () => useSyncExternalStore(subscribe, () => sent);
export const useFiles = (key: string) => useSyncExternalStore(subscribe, () => waiting.get(key) ?? none);
export const useRefused = (key: string) => useSyncExternalStore(subscribe, () => refused.has(key));
export const useGone = () => useSyncExternalStore(subscribe, () => gone);
export const isShown = (owner: string, thread: string) => shown.get(owner) === thread;

export function refuse(key: string, on: boolean) {
  if (refused.has(key) === on) return;
  if (on) refused.add(key);
  else refused.delete(key);
  emit();
}

export function hideTalk(thread: string, on: boolean) {
  const next = new Set(gone);
  if (on) next.add(thread);
  else next.delete(thread);
  gone = next;
  emit();
}

/** The panel says which talk is in sight; the answers there are seen. */
export function look(owner: string, thread: string | null) {
  shown.set(owner, thread);
  return () => {
    if (shown.get(owner) === thread) shown.delete(owner);
  };
}

export function openTalk(owner: string, thread: string | null) {
  const old = talks.get(owner);
  // «Новый разговор» after «Новый разговор» is the same empty one, unless its first question is on its way
  const busy = sent.some((q) => q.owner === owner && q.room === old?.room);
  if (old && old.thread === thread && (thread || !busy)) return;
  talks.set(owner, { thread, room: (old?.room ?? 0) + 1 });
  emit();
}

/** The service has named a new talk: it stays the same one for the page, with its unsent words and files. */
function nameTalk(owner: string, room: number, thread: string) {
  const open = talks.get(owner);
  if (open?.room === room && open.thread === null) {
    const [from, to] = [draftKey(owner, null), draftKey(owner, thread)];
    bindNewThread(owner, thread);
    const files = waiting.get(from);
    if (files) waiting.set(to, files);
    waiting.delete(from);
    talks.set(owner, { thread, room });
  }
  sent = sent.map((q) => (q.owner === owner && q.room === room && !q.thread ? { ...q, thread } : q));
  emit();
}

/** The service has begun with a question: by it a new talk has its name before the answer is there. */
export function adopt(owner: string, id: string, thread: string) {
  const q = sent.find((other) => other.owner === owner && other.id === id);
  if (q && !q.thread) nameTalk(owner, q.room, thread);
}

const change = (id: string, patch: Partial<Sent>) => {
  sent = sent.map((q) => (q.id === id ? { ...q, ...patch } : q));
  emit();
};
/** The service tells about it itself now. */
export function told(ids: readonly string[]) {
  if (!sent.some((q) => q.state !== "sending" && ids.includes(q.id))) return;
  sent = sent.filter((q) => q.state === "sending" || !ids.includes(q.id));
  emit();
}
const forget = (id: string) => {
  sent = sent.filter((q) => q.id !== id);
  emit();
};
/** The service keeps a question it has begun with, and says so with its refusal. */
const keeps = (error: unknown) => error instanceof ApiError && !!error.extra.question_thread;
// the page is about to load anew: such a question would go with it
tellUnsent(() =>
  sent
    .filter((q) => (q.state === "sending" ? !q.posted : !keeps(q.error)))
    .map((q) => [draftKey(q.owner, q.thread), { text: q.text, named: q.named ?? [] }]),
);

const setFiles = (key: string, chips: readonly Chip[]) => {
  waiting.set(key, chips);
  emit();
};
const setChip = (id: string, patch: Partial<Chip>) => {
  for (const [key, chips] of waiting)
    if (chips.some((chip) => chip.id === id)) {
      waiting.set(
        key,
        chips.map((chip) => (chip.id === id ? { ...chip, ...patch, checking: false } : chip)),
      );
      emit();
      return true;
    }
  return false;
};

/** Files for the field. A text is read by the service at once, so what cannot go says so before the question does; a
 * picture goes with its question. */
export function addFiles(key: string, files: readonly File[], pasted = false) {
  const chips = files.map(
    (blob): Chip => ({
      id: crypto.randomUUID(),
      blob,
      name: blob.name,
      size: blob.size,
      kind: "text",
      pasted: pasted && blob.type.startsWith("image/"),
      checking: true,
    }),
  );
  setFiles(key, [...(waiting.get(key) ?? none), ...chips]);
  for (const chip of chips) void examine(chip, pasted);
}

async function examine(chip: Chip, pasted: boolean) {
  const file = chip.blob;
  if (!file) return;
  const seen = await prepare(file, pasted).catch((): Partial<Chip> => ({ problem: "unsupported_file" }));
  if (seen.problem || seen.kind === "image") {
    setChip(chip.id, seen);
    return;
  }
  try {
    const { id, ...meta } = await upload(file, file.name);
    // taken away while it was read
    if (!setChip(chip.id, { ...meta, uploaded: id })) discard([id]);
  } catch (error) {
    const code = error instanceof ApiError ? error.code : undefined;
    setChip(chip.id, { problem: code && FILE_ERRORS.has(code) ? code : "upload_failed" });
  }
}

export function dropFile(key: string, id: string) {
  const chips = waiting.get(key) ?? none;
  const uploaded = chips.find((chip) => chip.id === id)?.uploaded;
  if (uploaded) discard([uploaded]);
  setFiles(
    key,
    chips.filter((chip) => chip.id !== id),
  );
}

/** The files of a question as the service names them: a picture of this window with its bytes. */
export const seenFiles = (files?: readonly Receipt[]): Chip[] =>
  files?.map(({ id, missing, repeated, ...file }) => ({
    ...file,
    ...previews.get(id),
    id,
    missing,
    repeated,
  })) ?? [];
/** A picture that nobody keeps: the question cannot be asked again as it was. */
export const lostFile = (files?: readonly Chip[]) =>
  !!files?.some((file) => file.missing || (file.kind === "image" && !file.blob));

export type Ask = {
  text: string;
  /** The same question once more: under its own key where no answer came, else as a new one. */
  id?: string;
  thread: string | null;
  room: number;
  /** Left out — none of its own: the pictures of this talk go once more. */
  files?: readonly Chip[];
  seen?: readonly string[];
  selected?: string;
  write?: boolean;
  named?: readonly Mention[];
};

/** These files went with their question: they leave the field, a refused one stays there. */
export function takeFiles(key: string, went: readonly Chip[]) {
  if (!went.length) return;
  const ids = new Set(went.map((chip) => chip.id));
  setFiles(
    key,
    (waiting.get(key) ?? none).filter((chip) => !ids.has(chip.id)),
  );
}

/** Sends a question. It stands in the list at once and never throws: what became of it is said there. False — he
 * still answers another one, and it was not taken. */
export function ask(qc: QueryClient, to: To, item: Ask): boolean {
  const id = item.id ?? crypto.randomUUID();
  if (sent.some((q) => q.owner === to.owner && q.state === "sending")) return false;
  let files = item.files ?? none;
  let repeated = files.length > 0 && files.every((file) => file.repeated);
  const last = item.thread && to.pictures && !item.files ? lastPictures.get(item.thread) : undefined;
  if (last?.length) {
    files = last;
    repeated = true;
  }
  const { seen, selected } = item.seen ? item : (abouts.get(id) ?? {});
  if (seen) abouts.set(id, { seen, selected });
  const q: Sent = {
    id,
    owner: to.owner,
    thread: item.thread,
    room: item.room,
    text: item.text,
    at: new Date().toISOString(),
    files,
    repeated,
    seen,
    selected,
    write: item.write,
    named: item.named,
    fresh: !item.id,
    state: "sending",
  };
  sent = [...sent.filter((other) => other.id !== id), q];
  emit();
  mine.add(id);
  asked.set(id, to.profile);
  rememberRetry(to.owner, to.profile);
  // the crystal thinks while a question is on its way: it watches these keys
  const run = qc.getMutationCache().build(qc, {
    mutationKey: ["keeper-work", ...to.scope],
    mutationFn: () => post(to, id),
  });
  void run
    .execute(undefined)
    .then(
      (turn) => arrived(qc, to, id, turn),
      (error: unknown) => failed(qc, to, id, error),
    )
    .finally(() => qc.invalidateQueries({ queryKey: ["chat-agents", ...to.scope] }));
  return true;
}

/** «Стоп» before the question has left. */
class Stopped extends Error {}
const going = (id: string) => {
  const q = sent.find((other) => other.id === id);
  if (q?.state !== "sending") throw new Stopped();
  return q;
};

async function post(to: To, id: string, again = false): Promise<Turn> {
  const files: Chip[] = [];
  for (const chip of going(id).files) {
    // a picture is used up by each attempt, a text stays where it is
    const blob = chip.kind === "image" || !chip.uploaded ? chip.blob : undefined;
    const meta = blob && (await upload(blob, chip.pasted ? "picture" : (chip.name ?? blob.name)));
    files.push(meta ? { ...chip, uploaded: meta.id } : chip);
    if (meta && chip.kind === "image") keepPicture(meta.id, chip);
  }
  const q = going(id);
  change(id, { files, posted: true });
  const ids = files.map((chip) => chip.uploaded ?? chip.id);
  const folder = newNoteFolder();
  try {
    return data(
      await api.POST("/chat/conversations/{slot}", {
        params: { path: { slot: SLOT } },
        body: {
          client_key: id,
          profile: to.profile,
          message: q.text,
          task: "ask",
          ...(ids.length ? { files: ids } : {}),
          ...(q.repeated ? { repeat_pictures: true } : {}),
          ...(q.thread ? { thread: q.thread } : {}),
          ...(q.seen?.length ? { seen: [...q.seen] } : {}),
          ...(q.selected ? { selected: q.selected } : {}),
          ...(q.write ? { write: true } : {}),
          // where the person keeps new notes, for words he writes down at once
          ...(folder ? { folder } : {}),
        },
      }),
    );
  } catch (error) {
    // an upload lives a day: one that is gone goes again, once
    const gone = error instanceof ApiError && error.code === "file_gone" ? error.extra.file_id : null;
    const lost = files.find((chip) => chip.uploaded === gone && chip.blob);
    if (!lost || again) throw error;
    change(id, { files: files.map((chip) => (chip === lost ? { ...chip, uploaded: undefined } : chip)) });
    return post(to, id, true);
  }
}

function keepPicture(id: string, chip: Chip) {
  previews.set(id, { ...chip, repeated: undefined });
  for (const old of [...previews.keys()].slice(0, Math.max(0, previews.size - KEPT))) previews.delete(old);
}

function arrived(qc: QueryClient, to: To, id: string, turn: Turn) {
  const q = sent.find((other) => other.id === id);
  const pictures = (turn.files ?? []).flatMap((file, i) => {
    const chip = q?.files[i];
    return file.kind === "image" && chip?.blob ? [{ ...chip, id: file.id, repeated: true }] : [];
  });
  // a replay of an answer lost on the way back carries the ids of the first attempt
  for (const chip of pictures) keepPicture(chip.id, chip);
  if (pictures.length) lastPictures.set(turn.thread, pictures);
  if (q && !q.thread) nameTalk(to.owner, q.room, turn.thread);
  const key = historyKey(to.scope, turn.thread);
  const read = !!qc.getQueryData<History>(key);
  const { offer } = turn;
  // a newer card puts the older ones that still wait aside, as the service does
  const aside = (row: Turn): Turn =>
    offer && row.offer?.state === "offered" ? { ...row, offer: { ...row.offer, state: "left" } } : row;
  qc.setQueryData<History>(key, (old) =>
    // a talk nobody has read here is read whole, not begun with its last answer
    old || (q && !q.thread)
      ? {
          thread: null,
          ...old,
          unanswered: old?.unanswered?.filter((other) => other.id !== turn.id),
          turns: [...(old?.turns ?? []).filter((row) => row.id !== turn.id).map(aside), turn].slice(-100),
        }
      : old,
  );
  // still being read, and may have been told of the time before the answer
  if (!read && q?.thread) void qc.invalidateQueries({ queryKey: key });
  if (offer) comes(turn.id);
  forget(id);
  void qc.invalidateQueries({ queryKey: threadsKey(to.scope) });
  if (offer?.state === "written") wrote(qc);
  joined(qc, turn.question);
  if (!isShown(to.owner, turn.thread))
    readyAnswer(to.owner, { id: turn.id, thread: turn.thread, title: turn.question });
}

function failed(qc: QueryClient, to: To, id: string, error: unknown) {
  const q = sent.find((other) => other.id === id);
  if (!q) return;
  const extra: Record<string, unknown> = error instanceof ApiError ? error.extra : {};
  const code = (error instanceof ApiError && error.code) || "";
  if (code === "thread_full") return onward(qc, to, q);
  const thread = q.thread ?? (typeof extra.question_thread === "string" ? extra.question_thread : null);
  if (thread && !q.thread) nameTalk(to.owner, q.room, thread);
  if (error instanceof Stopped || code === "stopped") change(id, { state: "stopped" });
  else if ((FILE_ERRORS.has(code) || code === "chat_busy") && takeBack(id, code, extra.file_id)) return;
  else change(id, { state: "failed", error });
  rememberRetry(to.owner, to.profile, async () => {
    const now = sent.find((other) => other.id === id) ?? { ...q, thread };
    // a picture that went is sent again from this window, a text by its id
    ask(qc, to, now);
  });
  // the question stands in its talk by now: the service says why it has no answer
  if (thread) void qc.invalidateQueries({ queryKey: historyKey(to.scope, thread) });
  void qc.invalidateQueries({ queryKey: threadsKey(to.scope) });
  joined(qc, q.text);
}

/** The talk has no room for one more: the question goes on in a new one by itself, and nothing is said about it. */
function onward(qc: QueryClient, to: To, { id, thread, text, files, seen, selected, write, named }: Sent) {
  forget(id);
  const open = talks.get(to.owner)?.thread === thread;
  if (open) openTalk(to.owner, null);
  ask(qc, to, {
    text,
    thread: null,
    // the person reads another talk by now: that one stays open
    room: open ? roomOf(to.owner) : -1,
    files: files.length ? files.map((chip) => ({ ...chip, repeated: undefined })) : undefined,
    seen,
    selected,
    write,
    named,
  });
}

/** A question that did not even begin goes back into the field, with the reason on its file. False — the field holds
 * other words by now. */
function takeBack(id: string, code: string, file: unknown): boolean {
  const q = sent.find((other) => other.id === id);
  const key = q?.fresh && draftKey(q.owner, q.thread);
  if (!q || !key || draft(key).text || (!q.thread && talks.get(q.owner)?.room !== q.room)) return false;
  const pictures = code.startsWith("picture") || code === "file_no_images";
  const bad =
    q.files.find((chip) => chip.uploaded === file) ??
    q.files.find((chip) => (chip.kind === "image") === pictures) ??
    q.files[0];
  const files = q.files.map((chip) =>
    chip === bad && FILE_ERRORS.has(code) ? { ...chip, uploaded: undefined, problem: code } : chip,
  );
  updateDraft(key, { text: q.text, named: q.named ?? [] });
  if (q.selected) returnSelected(q.owner);
  if (code === "chat_busy") refused.add(key);
  waiting.set(key, [...(q.repeated ? none : files), ...(waiting.get(key) ?? none)]);
  forget(id);
  return true;
}

/** «Остановить»: before the question has left here, or there where it is in work. What came of it stays. */
export async function stop(qc: QueryClient, scope: readonly unknown[], id: string, thread: string | null) {
  const q = sent.find((other) => other.id === id);
  if (q?.state === "sending" && !q.posted) return change(id, { state: "stopped" });
  await api
    .POST("/chat/conversations/{slot}/stop", {
      params: { path: { slot: SLOT } },
      body: { client_key: id },
    })
    .catch(() => undefined);
  // asked in another window, or before this page was loaded: nobody here waits for its answer
  if (!q && thread) await qc.invalidateQueries({ queryKey: historyKey(scope, thread) });
  if (!q) void qc.invalidateQueries({ queryKey: ["chat-agents", ...scope] });
}

/** Wider than the words the service joins duplicates at (DUPLICATES_ASK of agents/chat.py): a question taken for an
 * order by mistake costs one more reading. */
const JOINS = /(?:объедин|убер|убра|merge|join)[\s\S]*(?:дубл|повтор|dup)/i;
/** The question is over. An order to join duplicates, also one that failed midway, may have changed any record of the
 * page and the outcome of the pairs on his earlier cards. */
export function joined(qc: QueryClient, question: string) {
  if (JOINS.test(question)) refreshAfterMerge(qc);
}

/** A record was written, put away or brought back: the lists of the page are read again. */
export function wrote(qc: QueryClient) {
  // the first questions are others once there is something to ask about
  for (const key of [...WRITTEN, "chat-starters"]) void qc.invalidateQueries({ queryKey: [key] });
}
