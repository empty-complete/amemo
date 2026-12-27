// Очередь записи с окном отмены (разд. 5.9): пакет уходит через 6 с, при уходе со страницы — сразу с keepalive.
// Обратимые действия (перенос в папку, apply) выполняются сразу, а «Отменить» делает обратное (revert): обновление
// страницы в окне отмены их не теряет, и тост «Перенесено» говорит правду.
import { useSyncExternalStore } from "react";
import { apiFetch } from "../../api/auth";
import { langHeaders } from "../../api/client";
import { ApiError, errorText, problemFromResponse, problemText } from "../../api/errors";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { mapBus } from "../map/bus";
import type { MapNode } from "../map/model";
import { type LinkProposal, type Proposal, withSummary } from "./proposal";

type Submitted = components["schemas"]["Submitted"];
type CheckIssue = components["schemas"]["CheckIssue"];

export const UNDO_MS = 6000;

export interface Pending {
  id: string;
  label: string;
  what: string;
  about: string[];
  kind: string;
  body: { proposals: Proposal[]; links: LinkProposal[]; reason?: string; crystal?: string };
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
  notice?: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  onDone?: (r: Submitted) => void;
  onIssues?: (issues: CheckIssue[], message: string) => void;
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
}
const coming = new Map<Coming, Promise<Submitted | null | undefined>>();
/** Saves of a shared text (true: written): they go past the queue, and the pencil waits for them as for the others. */
const together = new Map<Promise<boolean>, string>();
const subs = new Set<() => void>();
const emit = () => {
  items = [...items];
  for (const s of subs) s();
};

/** A failed action whose caller gave no onIssues: one line in the toast stack says why (audit moves-fail-silently). */
export interface Failure {
  id: string;
  text: string;
  /** Without a connection the button of the line does the same deed again. */
  again?: () => void;
}
export const FAILURE_MS = 8000;
let failures: Failure[] = [];
const failSubs = new Set<() => void>();
const emitFailures = () => {
  failures = [...failures];
  for (const s of failSubs) s();
};

export function dismissFailure(id: string) {
  failures = failures.filter((f) => f.id !== id);
  emitFailures();
}

function addFailure(id: string, text: string, again?: () => void) {
  failures.push({ id, text, again });
  emitFailures();
  setTimeout(() => dismissFailure(id), FAILURE_MS);
}

/** A text whose editor is gone was not saved, and the person is on another page: the line says which one, and why. */
export function failed(text: string) {
  addFailure(`text-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text);
}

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
  const text = err ? problemText(err) : i18n.t("region.offline");
  if (p.onIssues) {
    p.onIssues(issues, text);
    return;
  }
  const why = text.replace(/[.!?]$/, "");
  if (!deed) {
    addFailure(`${p.id}-failed`, i18n.t("write.failed", { why }));
    return;
  }
  const offline = !err?.status || err.code === "needs_connection";
  addFailure(
    `${p.id}-${Date.now().toString(36)}`,
    i18n.t(offline ? "write.offline" : "write.refused", { what: deed.not, why }),
    offline ? deed.again : undefined,
  );
}

const url = () => `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/submit`;

/** Resolves with the answer of the service; null: refused. */
function send(p: Pending, keepalive = false): Promise<Submitted | null> {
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
    const res = await apiFetch(url(), {
      method: "POST",
      headers: { "content-type": "application/json", ...langHeaders() },
      body: JSON.stringify({ ...withSummary(p.body), client_key: p.id.slice(1) }),
      keepalive,
    });
    if (!res.ok) throw await problemFromResponse(res);
    const answer = (await res.json()) as Submitted;
    p.onDone?.(answer);
    return answer;
  } catch (e) {
    mapBus.retract(p.id);
    fail(p, e instanceof ApiError ? e.issues : [], e);
    return null;
  }
}

/** Поставить пакет: тост «Записано · Отменить», вспышка атома, отправка по истечении окна. */
export function enqueue(p: Omit<Pending, "id" | "timer">, node?: Omit<MapNode, "id">) {
  const id = `@new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const item: Pending = { ...p, id, timer: null };
  if (item.apply) {
    const deed = { not: i18n.t("write.not_moved"), again: () => enqueue(p) };
    item.applying = act(item, item.apply, p.kind === "move" ? deed : undefined);
    item.timer = setTimeout(() => drop(item.id), item.notice ? 2400 : 8000);
    items.push(item);
    emit();
    return id;
  }
  item.timer = setTimeout(() => send(item), UNDO_MS);
  items.push(item);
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
export function say(ref: string, toast: string, button: string, press: () => void) {
  enqueue({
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

/** Only completed actions can linger. A pending save keeps its original deadline. */
export function holdUndo(id: string, hold: boolean) {
  const item = items.find((x) => x.id === id);
  if (!item?.apply) return;
  if (item.timer) clearTimeout(item.timer);
  item.timer = hold ? null : setTimeout(() => drop(id), item.notice ? 2400 : 8000);
}

export function notice(toast: string) {
  enqueue({
    label: toast,
    what: toast,
    kind: "",
    about: [],
    body: { proposals: [], links: [] },
    toast,
    notice: true,
    apply: async () => {},
  });
}

/** Its editor opens: such a line would put the text of before under what is typed now. */
export function hush(ref: string) {
  for (const p of items.filter((x) => x.button && x.about.includes(ref))) drop(p.id);
}

/** A text of this record ended, and make puts it into the queue (enqueue: the id; undefined: nothing to send). Until
 * then the record is landing too: whatever waits for its saves waits for this one. there: false once the queue was
 * emptied. */
export function lands(recordId: string, make: (there: () => boolean) => Promise<string | undefined>) {
  const text: Coming = { record: recordId, now: null };
  const made = async () => {
    const id = await make(() => coming.has(text));
    const p = items.find((x) => x.id === id);
    if (!p || !text.now) return undefined;
    if (p.timer) clearTimeout(p.timer);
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
  const p = items.find((x) => x.id === id);
  if (p?.timer) clearTimeout(p.timer);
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
  for (const p of items.filter((x) => !x.apply)) {
    if (p.timer) clearTimeout(p.timer);
    void send(p, true);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushAll);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAll();
  });
}

const saves = (p: Pending, recordId: string) =>
  !p.apply && p.body.proposals.some((x) => x.record_id === recordId);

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
  for (const p of items.filter((x) => saves(x, recordId))) {
    if (p.timer) clearTimeout(p.timer);
    void send(p);
  }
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
  for (const p of items) if (p.timer) clearTimeout(p.timer);
  items = [];
  underWay.clear();
  coming.clear();
  together.clear();
  failures = [];
  emit();
  emitFailures();
}
