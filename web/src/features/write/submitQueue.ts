// Очередь записи с окном отмены (разд. 5.9): пакет уходит через 8 с, при уходе со страницы — сразу с keepalive.
// Обратимые действия (перенос в папку, apply) выполняются сразу, а «Отменить» делает обратное (revert): обновление
// страницы в окне отмены их не теряет, и тост «Перенесено» говорит правду.
import { useSyncExternalStore } from "react";
import { apiFetch } from "../../api/auth";
import { langHeaders } from "../../api/client";
import { ApiError, errorText, LocalError, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { mapBus } from "../map/bus";
import type { MapNode } from "../map/model";
import { type LinkProposal, type Proposal, withSummary } from "./proposal";
import { within } from "./within";

type Submitted = components["schemas"]["Submitted"];
type CheckIssue = components["schemas"]["CheckIssue"];

export const UNDO_MS = 8000;
export const BRIEF_MS = 2400;
/** How often a line looks whether its time runs or stands. */
const STEP_MS = 250;
/** Lines of the queue on the screen at once: an older one goes early, and its packet is sent. */
const LINES = 3;
/** So long a text waits for the answer: then it stays on this computer, and goes again under the same key. */
const ANSWER_MS = 15_000;

/** What goes out: the same body under the same key is written once, however often it is sent. */
export type Batch = {
  proposals: Proposal[];
  links: LinkProposal[];
  reason?: string;
  crystal?: string;
  /** Places of the text that was pasted, not typed (pasted.ts). */
  pasted?: number[][];
};

export interface Pending {
  id: string;
  /** The typed text of a stored record: the key it is sent under each time. Without it the id is the key. */
  key?: string;
  label: string;
  what: string;
  about: string[];
  kind: string;
  /** The record it is of, when it has no proposal that says so: only links were typed there. */
  record?: string;
  body: Batch;
  /** Текст тоста целиком («Подтверждено», «Перенесено в «Архив»»); без него — «Записано: <what>». */
  toast?: string;
  /** The word of its button; without it — «Отменить». */
  button?: string;
  /** Свой адрес вместо /submit (решение в очереди, оформление записи): выполняется после окна отмены. Запись,
   * которую оно меняет, — в body.proposals: страница показывает её такой сразу, а карандаш ждёт ответа. */
  run?: (keepalive: boolean) => Promise<void>;
  /** Обратимое действие: выполняется сразу; «Отменить» — revert. */
  apply?: () => Promise<void>;
  revert?: () => Promise<void>;
  /** Идущее apply: «Отменить» ждёт его, чтобы обратное действие не обогнало прямое. */
  applying?: Promise<boolean>;
  /** Nobody is to undo it: it goes at once and has no line. */
  now?: boolean;
  /** It is typed in another window by now: it does not go. */
  taken?: () => boolean;
  /** Stops its time. */
  stop: () => void;
  /** It goes out now: from here on the service may have it. */
  onSend?: (body: Batch) => void;
  /** Only to be read («Скопировано»): a short time, and nothing to undo. */
  brief?: boolean;
  /** Pressed in the panel of the talk: the line stands there, over the field, while the panel is open. */
  talk?: boolean;
  onDone?: (r: Submitted) => void;
  onIssues?: (issues: CheckIssue[], message: string, error: unknown) => void;
  /** «Отменить»: the packet did not go out. */
  onUndo?: () => void;
}

let items: Pending[] = [];
/** Batches whose answer has not come yet. */
const underWay = new Map<Pending, Promise<Submitted | null>>();
/** A text whose editor is gone and whose packet is not made yet: its tags and the names in it are being asked. now: it
 * goes out as soon as it is made, past the time to undo. */
interface Coming {
  record: string;
  now: "send" | "leave" | null;
  /** Letters sent before are asked about: it cannot be taken back any more. */
  asks: boolean;
}
const coming = new Map<Coming, Promise<Submitted | null | undefined>>();
/** Saves of a shared text (true: written): they go past the queue, and the pencil waits for them as for the others. */
const together = new Map<Promise<boolean>, string>();
const subs = new Set<() => void>();
const emit = () => {
  items = [...items];
  for (const s of subs) s();
};

/** Told by the lines on the screen: the pointer or the focus is on them. */
let stands = () => false;
export function standWhile(looks: () => boolean) {
  stands = looks;
  return () => {
    stands = () => false;
  };
}

/** The time of a line: it stands while one reads or reaches for it. A tab that sleeps does not make it longer. The
 * answer stops it. */
function clock(ms: number, over: () => void): () => void {
  let left = ms;
  let since = Date.now();
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(step, Math.min(STEP_MS, left));
  };
  const step = () => {
    if (typeof document === "undefined") return; // the page is gone: a test that ended before its line
    const now = Date.now();
    if (document.visibilityState === "hidden" || !stands()) left -= Math.max(now - since, STEP_MS);
    since = now;
    if (left <= 0) over();
    else next();
  };
  next();
  return () => clearTimeout(timer);
}

/** A failed action whose caller gave no onIssues: one line in the toast stack says why (audit moves-fail-silently). A
 * line that leads to a place has the word for it instead of «Закрыть». */
export interface Failure {
  id: string;
  text: string;
  go?: { word: string; press: () => void };
  /** Good news: not red. */
  calm?: boolean;
  /** It goes only when it is pressed or closed. */
  stays?: boolean;
}
export const FAILURE_MS = 8000;
let failures: Failure[] = [];
const failClocks = new Map<string, () => void>();
const failSubs = new Set<() => void>();
const emitFailures = () => {
  failures = [...failures];
  for (const s of failSubs) s();
};

export function dismissFailure(id: string) {
  failClocks.get(id)?.();
  failClocks.delete(id);
  failures = failures.filter((f) => f.id !== id);
  emitFailures();
}

function addFailure(id: string, text: string, more: Omit<Failure, "id" | "text"> = {}) {
  failures.push({ id, text, ...more });
  emitFailures();
  if (!more.stays)
    failClocks.set(
      id,
      clock(FAILURE_MS, () => dismissFailure(id)),
    );
}

const lineId = () => `text-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** A text whose editor is gone was not saved, and the person is on another page: the line says which one, and why. */
export const failed = (text: string, go?: Failure["go"]) => addFailure(lineId(), text, { go });

/** What was typed in a window that is gone is saved, or was found. */
export const notice = (text: string, go: Failure["go"], stays = false) =>
  addFailure(lineId(), text, { go, stays, calm: true });

/** A new record is written, but its folder («куда класть новые записи») refused it: the line says so. */
export function notFiled(e: unknown) {
  const why = errorText(e, i18n.t("region.offline"));
  addFailure(`filing-${Date.now().toString(36)}`, i18n.t("write.not_filed", { why }));
}

/** A deed that was done at once and came back refused: what did not happen («Не перенесено»), and how to repeat it. */
interface Deed {
  not: string;
  again: () => void;
}

/** The one place a refusal goes: the caller's onIssues, or else a failure line with the service's reason. */
function fail(p: Pending, issues: CheckIssue[], e: unknown, deed?: Deed) {
  const err = e instanceof ApiError ? e : null;
  const text = errorText(e, i18n.t("region.offline"));
  if (p.onIssues) {
    p.onIssues(issues, text, e);
    return;
  }
  const why = text.replace(/[.!?]$/, "");
  if (!deed) {
    addFailure(`${p.id}-failed`, i18n.t("write.failed", { why }));
    return;
  }
  const offline = !(e instanceof LocalError) && (!err?.status || err.code === "needs_connection");
  addFailure(
    `${p.id}-${Date.now().toString(36)}`,
    i18n.t(offline ? "write.offline" : "write.refused", { what: deed.not, why }),
    offline ? { go: { word: i18n.t("write.again"), press: deed.again } } : {},
  );
}

const url = () => `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/submit`;

/** The own service could not ask the server of a crystal, or cannot yet: the server may have the packet by now. */
const NOT_ASKED = ["needs_connection", "first_read_running"];
/** There was no answer: the service may have the packet or not. Any other error is a refusal. */
export const noAnswer = (e: unknown) =>
  !(e instanceof ApiError) ||
  [0, 408, 429, 502, 503, 504].includes(e.status) ||
  NOT_ASKED.includes(e.code ?? "");

async function request(body: Batch, key: string, keepalive: boolean): Promise<Submitted> {
  const res = await apiFetch(url(), {
    method: "POST",
    headers: { "content-type": "application/json", ...langHeaders() },
    body: JSON.stringify({ ...body, client_key: key }),
    keepalive,
  });
  if (!res.ok) throw await problemFromResponse(res);
  return (await res.json()) as Submitted;
}

/** A typed text goes to the service: the answer, or the error of it. */
export async function post(body: Batch, key: string, keepalive = false): Promise<Submitted> {
  const answer = await within(request(body, key, keepalive), ANSWER_MS, null);
  if (!answer) throw new Error("no answer");
  return answer;
}

/** Resolves with the answer of the service; null: refused. */
function send(p: Pending, keepalive = false): Promise<Submitted | null> {
  p.stop();
  const going = deliver(p, keepalive).finally(() => {
    underWay.delete(p);
    emit();
  });
  underWay.set(p, going);
  return going;
}

async function deliver(p: Pending, keepalive: boolean): Promise<Submitted | null> {
  items = items.filter((x) => x.id !== p.id);
  emit();
  if (p.run) {
    try {
      await p.run(keepalive);
      const done = {} as Submitted;
      p.onDone?.(done);
      return done;
    } catch (e) {
      fail(p, [], e);
      return null;
    }
  }
  try {
    const body = withSummary(p.body);
    p.onSend?.(body);
    const answer = await (p.key ? post(body, p.key, keepalive) : request(body, p.id.slice(1), keepalive));
    p.onDone?.(answer);
    return answer;
  } catch (e) {
    mapBus.retract(p.id);
    fail(p, e instanceof ApiError ? e.issues : [], e);
    return null;
  }
}

/** The time of a line is over: its packet goes out, or it had only to be read. */
function over(p: Pending) {
  if (p.apply || p.taken?.()) drop(p.id);
  else void send(p);
}

/** Поставить пакет: тост «Записано · Отменить», вспышка атома, отправка по истечении окна. */
export function enqueue(p: Omit<Pending, "id" | "stop">, node?: Omit<MapNode, "id">) {
  const id = `@new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const item: Pending = { ...p, id, stop: () => {} };
  const early = () => {
    const [first] = items;
    if (first && items.length > LINES) over(first);
  };
  if (item.apply) {
    const deed = { not: i18n.t("write.not_moved"), again: () => enqueue(p) };
    item.applying = act(item, item.apply, p.kind === "move" ? deed : undefined);
    item.stop = clock(item.brief ? BRIEF_MS : UNDO_MS, () => over(item));
    items.push(item);
    early();
    emit();
    return id;
  }
  if (item.now) {
    void send(item);
    return id;
  }
  item.stop = clock(item.body.reason === "voice" ? 6000 : UNDO_MS, () => over(item));
  items.push(item);
  early();
  if (node) {
    mapBus.emit({
      node: { ...node, id },
      links: p.about.map((a) => ({ source: id, target: a, rel: "about" })),
    });
  }
  emit();
  return id;
}

/** A line about what was done with the text of a record, and the button that takes it back («Отменено · Вернуть»). */
export function say(ref: string, toast: string, button: string, press: () => void, talk = false) {
  enqueue({
    talk,
    label: toast,
    what: toast,
    kind: "",
    about: [ref],
    body: { proposals: [], links: [] },
    toast,
    button,
    apply: async () => {},
    revert: async () => press(),
  });
}

/** A line that only says what was done: «Ссылка скопирована». */
export function remark(toast: string, talk = false) {
  enqueue({
    talk,
    label: toast,
    what: toast,
    kind: "",
    about: [],
    body: { proposals: [], links: [] },
    toast,
    brief: true,
    apply: async () => {},
  });
}

/** Its editor opens: such a line would put the text of before under what is typed now. */
export function hush(ref: string) {
  for (const p of items.filter((x) => x.button && x.about.includes(ref))) drop(p.id);
}

/** A text of this record ended, and make puts it into the queue (enqueue: the id; undefined: nothing to send). Until
 * then the record is landing too: whatever waits for its saves waits for this one. there: false once the queue was
 * emptied, or the text taken back. asks: letters sent before are asked about first. */
export function lands(
  recordId: string,
  make: (there: () => boolean, asks: (on: boolean) => void) => Promise<string | undefined>,
) {
  const text: Coming = { record: recordId, now: null, asks: false };
  const made = async () => {
    const id = await make(
      () => coming.has(text),
      (on) => {
        text.asks = on;
      },
    );
    const p = items.find((x) => x.id === id);
    if (!p || !text.now) return undefined;
    return send(p, text.now === "leave");
  };
  const going = Promise.resolve()
    .then(made)
    .catch(() => undefined)
    .finally(() => {
      coming.delete(text);
      emit();
    });
  coming.set(text, going);
  emit();
}

/** Обратимое действие: выполнить, по успеху — onDone; сбой — тост убрать и сказать словами. */
async function act(p: Pending, fn: () => Promise<void>, deed?: Deed): Promise<boolean> {
  try {
    await fn();
    p.onDone?.({} as Submitted);
    return true;
  } catch (e) {
    drop(p.id);
    fail(p, [], e, deed);
    return false;
  }
}

function drop(id: string) {
  items.find((x) => x.id === id)?.stop();
  items = items.filter((x) => x.id !== id);
  emit();
}

export function undo(id: string) {
  const p = items.find((x) => x.id === id);
  if (!p) return;
  drop(id);
  if (p.apply) {
    const revert = p.revert;
    if (!revert) return;
    const back = (): Promise<boolean> =>
      act(p, revert, { not: i18n.t("write.not_undone"), again: () => void back() });
    // обратное — только после прямого и только если оно удалось
    void p.applying?.then((ok) => ok && back());
    return;
  }
  mapBus.retract(id);
  p.onUndo?.();
}

/** Всё, что ждёт окна, — сейчас и с keepalive: уход со страницы не теряет записанное. */
export function flushAll() {
  for (const text of coming.keys()) text.now = "leave";
  // обратимые действия уже выполнены — отправлять нечего
  for (const p of items.filter((x) => !x.apply && !x.taken?.())) void send(p, true);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushAll);
  document.addEventListener("visibilitychange", () => {
    // a phone may never come back to a hidden page. On a computer another tab is only looked at: the time to undo goes
    // on there, also for a text that others are to see
    if (document.visibilityState === "hidden" && window.matchMedia("(pointer: coarse)").matches) flushAll();
  });
}

const saves = (p: Pending, recordId: string) =>
  !p.apply && (p.record === recordId || p.body.proposals.some((x) => x.record_id === recordId));

/** A shared text of this record is on its way to the service. */
export function landsTogether(recordId: string, going: Promise<unknown>) {
  const end = going.then((done) => done === "saved" || done === "same").catch(() => false);
  together.set(end, recordId);
  void end.then(() => together.delete(end));
}

/** A save of this record is being made, waits for its time to undo, or for an answer. */
export const landing = (recordId: string) =>
  [...underWay.keys(), ...items].some((p) => saves(p, recordId)) ||
  [...coming.keys()].some((text) => text.record === recordId) ||
  [...together.values()].includes(recordId);

/** The packet of this record: in its time to undo, or sent and not answered yet. */
export const packetOf = (recordId: string): Proposal | undefined =>
  [...items, ...underWay.keys()]
    .filter((p) => saves(p, recordId))
    .flatMap((p) => p.body.proposals)
    .find((x) => x.record_id === recordId);

/** Where a text of this record is: in its time to undo, or on its way to the service. */
export function wayOf(recordId: string): "waits" | "going" | null {
  if (items.some((p) => saves(p, recordId))) return "waits";
  const going = [...underWay.keys()].some((p) => saves(p, recordId));
  return going || [...coming.keys()].some((text) => text.record === recordId) ? "going" : null;
}

/** The pencil within the time to undo: the text of this record goes on in its editor, and nothing goes out. False: none
 * waits, or the service may have it already. */
export function takeBack(recordId: string): boolean {
  const sent =
    [...underWay.keys()].some((p) => saves(p, recordId)) || [...together.values()].includes(recordId);
  const made = [...coming.keys()].filter((text) => text.record === recordId);
  const waits = items.filter((p) => saves(p, recordId));
  if (sent || made.some((text) => text.asks) || waits.some((p) => !p.key)) return false;
  if (!made.length && !waits.length) return false;
  for (const text of made) coming.delete(text);
  for (const p of waits) {
    mapBus.retract(p.id);
    drop(p.id);
  }
  emit();
  return true;
}

/** What became of the saves that waited. kept: the service put one beside the record, it waits for a decision and the
 * text of the record stays as it was. refused: one is not written, or has no answer. */
export interface Landed {
  kept: boolean;
  refused: boolean;
}

/** Send what waits for this record now; resolves when each of its saves has an answer. */
export async function landSaves(recordId: string): Promise<Landed> {
  const made = [...coming].filter(([text]) => text.record === recordId);
  for (const [text] of made) text.now = "send";
  const late = made.length ? await Promise.all(made.map(([, going]) => going)) : [];
  for (const p of items.filter((x) => saves(x, recordId))) void send(p);
  const [shared, answers] = await Promise.all([
    Promise.all([...together].filter(([, id]) => id === recordId).map(([going]) => going)),
    Promise.all([...underWay].filter(([p]) => saves(p, recordId)).map(([, going]) => going)),
  ]);
  answers.push(...late.filter((a) => a !== undefined));
  type Written = { record_id?: string; review_state?: string };
  const written = answers.flatMap((a) => (a?.records ?? []) as Written[]);
  return {
    kept: written.some((r) => r.record_id === recordId && r.review_state === "pending"),
    refused: shared.includes(false) || answers.includes(null),
  };
}

/** Every packet that is on its way has its answer, or the service has been silent for so long. */
export async function allSent(ms = 3000): Promise<void> {
  const going = [...coming.values(), ...together.keys(), ...underWay.values()];
  await Promise.race([Promise.allSettled(going), new Promise((done) => setTimeout(done, ms))]);
}

const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => subs.delete(fn);
};

export function usePending() {
  return useSyncExternalStore(
    subscribe,
    () => items,
    () => items,
  );
}

export function useFailures() {
  return useSyncExternalStore(
    (fn: () => void) => {
      failSubs.add(fn);
      return () => failSubs.delete(fn);
    },
    () => failures,
    () => failures,
  );
}

/** Для тестов: очистить очередь без отправки. */
export function resetQueue() {
  for (const p of items) p.stop();
  for (const stop of failClocks.values()) stop();
  failClocks.clear();
  items = [];
  underWay.clear();
  coming.clear();
  together.clear();
  failures = [];
  emit();
  emitFailures();
}
