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
};

export function crystalState(i: CrystalInput, now: number): CrystalState {
  if (i.attention) return "attention";
  if (i.dictating) return "listening";
  if (i.error) return "error";
  if (!i.connected) return "sleeping";
  if (i.streaming) return "answering";
  if (i.running) return "thinking";
  if (i.doneAt != null && now - i.doneAt < DONE_MS) return "done";
  return "idle";
}

/** Через сколько мс «готово» сменится покоем само; null — состояние само не сменится. */
export const nextChangeIn = (i: CrystalInput, now: number): number | null =>
  crystalState(i, now) === "done" && i.doneAt != null ? Math.max(0, i.doneAt + DONE_MS - now) : null;

export const isCrystalState = (s: unknown): s is CrystalState =>
  typeof s === "string" && (CRYSTAL_STATES as readonly string[]).includes(s);
