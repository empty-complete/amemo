// Состояния кристалла Каталиста и чистая функция выбора (план, §2). Порядок проверок — порядок важности.

export const CRYSTAL_STATES = [
  "idle",
  "listening",
  "thinking",
  "answering",
  "done",
  "attention",
  "error",
  "sleeping",
] as const;
export type CrystalState = (typeof CRYSTAL_STATES)[number];

/** Сколько держится «готово» после законченного ответа или запомненной записи. */
export const DONE_MS = 1200;
/** Сколько без дела до сна. */
export const SLEEP_AFTER_MS = 10 * 60_000;

export type CrystalInput = {
  /** Каталист подключён (есть хранитель, служба отвечает). */
  connected: boolean;
  /** Сбой последней операции, нет связи, нет входа, лимит. */
  error?: boolean;
  /** Запуск идёт: запрос в работе или фоновая работа хранителя. */
  running?: boolean;
  /** Ответ пишется потоком. */
  streaming?: boolean;
  /** Ждёт подтверждения или выбора человека. */
  attention?: boolean;
  /** Идёт диктовка. */
  dictating?: boolean;
  /** Когда закончился ответ или запомнилась запись (мс). */
  doneAt?: number | null;
  /** Когда в последний раз что-то происходило (мс). */
  lastActivityAt?: number | null;
};

export function crystalState(i: CrystalInput, now: number): CrystalState {
  if (i.attention) return "attention";
  if (i.dictating) return "listening";
  if (i.error) return "error";
  if (!i.connected) return "sleeping";
  if (i.streaming) return "answering";
  if (i.running) return "thinking";
  if (i.doneAt != null && now - i.doneAt < DONE_MS) return "done";
  if (i.lastActivityAt != null && now - i.lastActivityAt >= SLEEP_AFTER_MS) return "sleeping";
  return "idle";
}

/** Через сколько мс состояние сменится само («готово» → покой, покой → сон); null — само не сменится. */
export function nextChangeIn(i: CrystalInput, now: number): number | null {
  const state = crystalState(i, now);
  if (state === "done" && i.doneAt != null) return Math.max(0, i.doneAt + DONE_MS - now);
  if (state === "idle" && i.lastActivityAt != null)
    return Math.max(0, i.lastActivityAt + SLEEP_AFTER_MS - now);
  return null;
}

export const isCrystalState = (s: unknown): s is CrystalState =>
  typeof s === "string" && (CRYSTAL_STATES as readonly string[]).includes(s);
