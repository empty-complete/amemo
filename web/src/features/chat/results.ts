// A finished job waits for its own conversation. No title or question goes into storage.
import { useSyncExternalStore } from "react";
import { auth } from "../../api/auth";

export const ownerKey = (base?: string, agent?: string) => JSON.stringify([base, agent, auth.generation()]);

type Job = { id: string; thread: string; title: string; owner: string };
type Result = Job & { seen: boolean };
type Request = { owner: string; thread?: string };

const pending = new Map<string, Job>();
let ready: Result[] = [];
let request: Request | undefined;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const emit = () => {
  for (const fn of listeners) fn();
};

export function followJob(owner: string, job: { id: string; thread: string }, title: string) {
  if (ready.some((r) => r.owner === owner && r.id === job.id)) return;
  pending.set(job.id, { id: job.id, thread: job.thread, owner, title: title.trim().slice(0, 80) });
}

// Include jobs that started and finished between two polls.
export const pendingJobs = (owner: string) =>
  [...pending.values()].filter((job) => job.owner === owner).map((job) => job.id);

export function finishJob(id: string, state: string) {
  const job = pending.get(id);
  if (!job || !["completed", "partial", "failed", "cancelled"].includes(state)) return;
  pending.delete(id);
  if (state !== "completed" && state !== "partial") return;
  ready = [...ready, { ...job, seen: false }];
  emit();
}

/** An answer of the talk that came while nobody looked at it. */
export function readyAnswer(owner: string, answer: { id: string; thread: string; title: string }) {
  if (ready.some((r) => r.id === answer.id)) return;
  ready = [...ready, { ...answer, title: answer.title.trim().slice(0, 80), owner, seen: false }];
  emit();
}

export function openedJob(id: string) {
  pending.delete(id);
  if (!ready.some((r) => r.id === id)) return;
  ready = ready.filter((r) => r.id !== id);
  emit();
}

export function seenJob(id: string) {
  if (!ready.some((r) => r.id === id && !r.seen)) return;
  ready = ready.map((r) => (r.id === id ? { ...r, seen: true } : r));
  emit();
}

export function askPanel(owner: string, thread?: string) {
  request = { owner, thread };
  emit();
}

export function takeRequest(item: Request) {
  if (request !== item) return;
  request = undefined;
  emit();
}

export const useResult = (owner: string) =>
  useSyncExternalStore(subscribe, () => ready.find((r) => r.owner === owner));
export const useRequest = (owner: string) =>
  useSyncExternalStore(subscribe, () => (request?.owner === owner ? request : undefined));

// A repeat uses the same client key, model and conversation as the failed question.
const retries = new Map<string, () => Promise<unknown>>();
let generation = auth.generation();
auth.subscribe(() => {
  if (generation !== auth.generation()) retries.clear();
  generation = auth.generation();
});
export function rememberRetry(owner: string, profile: string, repeat?: () => Promise<unknown>) {
  const key = JSON.stringify([owner, profile]);
  if (repeat) retries.set(key, repeat);
  else retries.delete(key);
}
export const retryQuestion = (owner: string, profile: string) =>
  retries.get(JSON.stringify([owner, profile]));
