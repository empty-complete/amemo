// Работа команды (спецификация 2026-12-14-amemo-team-screens-design): «Новое» кристалла, отметка «прочитано» и виды
// записей кристалла. Компоненты зовут только эти функции.
import { queryOptions } from "@tanstack/react-query";
import { api, data } from "../client";
import type { components } from "../schema";

export type CrystalNews = components["schemas"]["CrystalNews"];
export type NewsEvent = components["schemas"]["NewsEvent"];
export type CrystalKinds = components["schemas"]["CrystalKinds"];

/** Событий «Нового» за один запрос; «Показать ещё» добавляет столько же, до NEWS_MAX (предел службы). */
export const NEWS_PAGE = 50;
export const NEWS_MAX = 500;

export const tw = {
  /** Цепочка замен записи одним запросом; ключ сбрасывает запись нового пакета (useSubmit). */
  replacements: (ref: string) =>
    queryOptions({
      queryKey: ["replacement-chain", ref],
      queryFn: async () => data(await api.GET("/records/{ref}/replacements", { params: { path: { ref } } })),
    }),
  /** «Новое» одного кристалла: важное (решения, отклонения, вопросы) или всё. Чтение отметку не двигает. */
  news: (crystal: string, all: boolean, limit = NEWS_PAGE) =>
    queryOptions({
      queryKey: ["news", crystal, all, limit],
      queryFn: async () =>
        data(
          await api.GET("/crystals/{id}/news", {
            params: { path: { id: crystal }, query: { all, limit } },
          }),
        ),
      staleTime: 15_000,
      retry: false,
    }),
  /** Разрешённые виды кристалла; counts — и число записей по видам (окно «Виды записей»: это count по кристаллу). */
  kinds: (crystal: string, counts = false) =>
    queryOptions({
      queryKey: ["crystal-kinds", crystal, counts],
      queryFn: async () =>
        data(
          await api.GET("/crystals/{id}/kinds", {
            params: { path: { id: crystal }, ...(counts ? { query: { counts: true } } : {}) },
          }),
        ),
      staleTime: 60_000,
      retry: false,
    }),
};

/** Отметить «Новое» кристалла прочитанным до cursor ответа (только вперёд). */
export async function markRead(crystal: string, cursor: string) {
  return data(
    await api.POST("/crystals/{id}/read", {
      params: { path: { id: crystal } },
      body: cursor ? { up_to: cursor } : {},
    }),
  );
}

/** Задать разрешённые виды кристалла от версии changedAt (changed_at прочитанного списка): список изменили после
 * чтения — 409 kinds_changed. */
export async function setKinds(crystal: string, allowed: string[], changedAt: string | null) {
  return data(
    await api.PUT("/crystals/{id}/kinds", {
      params: { path: { id: crystal } },
      body: { allowed, changed_at: changedAt },
    }),
  );
}

/** Новый список: из списка службы (не из словаря этого устройства — там могут быть не все виды сервера) меняется
 * только code. Без списка кристалл принимает всё: тогда основа — все известные здесь виды. */
export function toggledKinds(kinds: CrystalKinds, known: string[], code: string, on: boolean): string[] {
  const base = kinds.restricted ? (kinds.allowed ?? []) : known;
  return on ? [...new Set([...base, code])] : base.filter((c) => c !== code);
}
