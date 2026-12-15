// Работа команды (спецификация 2026-12-14-amemo-team-screens-design): «Новое» кристалла, отметка «прочитано» и виды
// записей кристалла. Компоненты зовут только эти функции.
import { queryOptions } from "@tanstack/react-query";
import { api, data } from "../client";
import type { components } from "../schema";

export type CrystalNews = components["schemas"]["CrystalNews"];
export type NewsEvent = components["schemas"]["NewsEvent"];
export type CrystalKinds = components["schemas"]["CrystalKinds"];

export const tw = {
  /** «Новое» одного кристалла: важное (решения, отклонения, вопросы) или всё. Чтение отметку не двигает. */
  news: (crystal: string, all: boolean) =>
    queryOptions({
      queryKey: ["news", crystal, all],
      queryFn: async () =>
        data(
          await api.GET("/crystals/{id}/news", {
            params: { path: { id: crystal }, query: { all, limit: 50 } },
          }),
        ),
      staleTime: 15_000,
      retry: false,
    }),
  /** Разрешённые виды кристалла и число записей по видам. */
  kinds: (crystal: string) =>
    queryOptions({
      queryKey: ["crystal-kinds", crystal],
      queryFn: async () =>
        data(await api.GET("/crystals/{id}/kinds", { params: { path: { id: crystal } } })),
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

/** Задать разрешённые виды кристалла. */
export async function setKinds(crystal: string, allowed: string[]) {
  return data(
    await api.PUT("/crystals/{id}/kinds", { params: { path: { id: crystal } }, body: { allowed } }),
  );
}
