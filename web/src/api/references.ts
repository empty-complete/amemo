// Список литературы (литература 8.4, lit-23b и lit-24): стили для меню, сам список и длинный список работой.
import { api, data } from "./client";
import type { components } from "./schema";

export type ReferenceList = components["schemas"]["ReferenceList"];
export type ReferenceStyle = components["schemas"]["ReferenceStyle"];
export type ReferenceJob = components["schemas"]["ReferenceListJob"];
/** Откуда карточки: выбранные записи, папка, тег или текст статьи («Из текста»). */
export type ReferenceSource = { refs: string[] } | { folder: string } | { tag: string } | { text: string };
export type ListOptions = { style: string; order: "cited" | "alpha"; language: "en" | "ru"; latin: boolean };
/** Ответ: готовый список или работа со счётом (карточек больше 300). */
export type ListAnswer = ReferenceList | components["schemas"]["ReferenceListStarted"];

export const referenceApi = {
  styles: async () => data(await api.GET("/references/styles")),
  list: async (source: ReferenceSource, options: ListOptions): Promise<ListAnswer> =>
    data(await api.POST("/references/list", { body: { ...source, ...options } })),
  job: async (id: string) => data(await api.GET("/references/list/{id}", { params: { path: { id } } })),
  stop: async (id: string) => data(await api.POST("/documents/jobs/{id}/stop", { params: { path: { id } } })),
};
