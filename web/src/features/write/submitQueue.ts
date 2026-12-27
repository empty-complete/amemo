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
  /** Не запись, а действие (перенос в папку): выполняется после окна отмены вместо /submit. */
  run?: (keepalive: boolean) => Promise<void>;
  /** Обратимое действие: выполняется сразу; «Отменить» — revert. */
  apply?: () => Promise<void>;
  revert?: () => Promise<void>;
  /** Идущее apply: «Отменить» ждёт его, чтобы обратное действие не обогнало прямое. */
  applying?: Promise<boolean>;
  timer: ReturnType<typeof setTimeout> | null;
  onDone?: (r: Submitted) => void;
  onIssues?: (issues: CheckIssue[], message: string) => void;
  /** What the service answered: the batch is written. */
  result?: Submitted;
}

let items: Pending[] = [];
/** Batches whose answer has not come yet. */
const underWay = new Map<Pending, Promise<void>>();
const subs = new Set<() => void>();
const emit = () => {
  items = [...items];
  for (const s of subs) s();
};

/** A failed action whose caller gave no onIssues: one line in the toast stack says why (audit moves-fail-silently). */
export interface Failure {
  id: string;
  text: string;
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

function addFailure(id: string, text: string) {
  failures.push({ id, text });
  emitFailures();
  setTimeout(() => dismissFailure(id), FAILURE_MS);
}

/** A new record is written, but its folder («куда класть новые записи») refused it: the line says so. */
export function notFiled(e: unknown) {
  const why = errorText(e, i18n.t("region.offline"));
  addFailure(`filing-${Date.now().toString(36)}`, i18n.t("write.not_filed", { why }));
}

/** The one place a refusal goes: the caller's onIssues, or else a failure line with the service's reason. */
function fail(p: Pending, issues: CheckIssue[], e: unknown) {
  const err = e instanceof ApiError ? e : null;
  const text = err ? problemText(err) : i18n.t("region.offline");
  if (p.onIssues) {
    p.onIssues(issues, text);
    return;
  }
  addFailure(`${p.id}-failed`, i18n.t("write.failed", { why: text.replace(/[.!?]$/, "") }));
}

const url = () => `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/submit`;

function send(p: Pending, keepalive = false): Promise<void> {
  const going = deliver(p, keepalive).finally(() => underWay.delete(p));
  underWay.set(p, going);
  return going;
}

async function deliver(p: Pending, keepalive: boolean) {
  items = items.filter((x) => x.id !== p.id);
  emit();
  if (p.run) {
    try {
      await p.run(keepalive);
      p.onDone?.({} as Submitted);
    } catch (e) {
      fail(p, [], e);
    }
    return;
  }
  try {
    const res = await apiFetch(url(), {
      method: "POST",
      headers: { "content-type": "application/json", ...langHeaders() },
      body: JSON.stringify({ ...withSummary(p.body), client_key: p.id.slice(1) }),
      keepalive,
    });
    if (!res.ok) throw await problemFromResponse(res);
    const r = (await res.json()) as Submitted;
    p.result = r;
    p.onDone?.(r);
  } catch (e) {
    mapBus.retract(p.id);
    fail(p, e instanceof ApiError ? e.issues : [], e);
  }
}

/** Поставить пакет: тост «Записано · Отменить», вспышка атома, отправка по истечении окна. */
export function enqueue(p: Omit<Pending, "id" | "timer">, node?: Omit<MapNode, "id">) {
  const id = `@new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const item: Pending = { ...p, id, timer: null };
  if (item.apply) {
    item.applying = act(item, item.apply);
    item.timer = setTimeout(() => drop(item.id), UNDO_MS);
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

/** Обратимое действие: выполнить, по успеху — onDone; сбой — тост убрать и сказать словами. */
async function act(p: Pending, fn: () => Promise<void>): Promise<boolean> {
  try {
    await fn();
    p.onDone?.({} as Submitted);
    return true;
  } catch (e) {
    drop(p.id);
    fail(p, [], e);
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
    // обратное — только после прямого и только если оно удалось
    if (revert) void p.applying?.then((ok) => ok && act(p, revert));
    return;
  }
  mapBus.retract(id);
}

/** Всё, что ждёт окна, — сейчас и с keepalive: уход со страницы не теряет записанное. */
export function flushAll() {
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
  !p.apply && !p.run && p.body.proposals.some((x) => x.record_id === recordId);

/** The saves of a record that wait for their time to undo or for an answer. */
export function savesOf(recordId: string): Pending[] {
  return [...underWay.keys(), ...items].filter((p) => saves(p, recordId));
}

/** Send what waits for this record now; resolves when each of its saves has an answer. */
export async function landSaves(recordId: string) {
  for (const p of items.filter((x) => saves(x, recordId))) {
    if (p.timer) clearTimeout(p.timer);
    void send(p);
  }
  await Promise.all([...underWay].filter(([p]) => saves(p, recordId)).map(([, going]) => going));
}

/** The revision a save made of this record over revision `over`; undefined until it is written. */
export function madeOver(p: Pending, recordId: string, over: number): string | undefined {
  if (!p.body.proposals.some((x) => x.record_id === recordId && x.base_revision === over)) return undefined;
  const made = (p.result?.records ?? []) as { record_id?: string; revision_id?: string }[];
  return made.find((r) => r.record_id === recordId)?.revision_id;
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
  failures = [];
  emit();
  emitFailures();
}
