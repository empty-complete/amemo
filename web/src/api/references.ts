// Список литературы (литература 8.4, lit-23b и lit-24): стили для меню, сам список и длинный список работой.
import { api, data } from "./client";
import type { components } from "./schema";

export type ReferenceList = components["schemas"]["ReferenceList"];
export type ReferenceStyle = components["schemas"]["ReferenceStyle"];
export type ReferenceJob = components["schemas"]["ReferenceListJob"];
/** Откуда карточки: выбранные записи, папка, тег, текст статьи или все карточки («Список» в «Ещё»). */
export type ReferenceSource =
  | { refs: string[] }
  | { folder: string }
  | { tag: string }
  | { text: string }
  | { all: true };
export type ListOptions = { style: string; order: "cited" | "alpha"; language: "en" | "ru"; latin: boolean };
/** Ответ: готовый список или работа со счётом (карточек больше 300). */
export type ListAnswer = ReferenceList | components["schemas"]["ReferenceListStarted"];

export const referenceApi = {
  styles: async () => data(await api.GET("/references/styles")),
  list: async (source: ReferenceSource, options: ListOptions): Promise<ListAnswer> =>
    data(await api.POST("/references/list", { body: { ...source, ...options, remember: false } })),
  job: async (id: string) => data(await api.GET("/references/list/{id}", { params: { path: { id } } })),
  stop: async (id: string) => data(await api.POST("/documents/jobs/{id}/stop", { params: { path: { id } } })),
};

export type StyleIndexEntry = components["schemas"]["StyleIndexEntry"];
export type StyleTable = components["schemas"]["StyleTableChange"];

/** Таблица «Стили» (литература 8.7, lit-25): убрать, вернуть, вернуть исходные, из файла, ещё стили. */
export const styleApi = {
  examples: async (examples: "ru" | "en") =>
    data(await api.GET("/references/styles", { params: { query: { examples } } })),
  use: async (id: string) =>
    data(await api.POST("/references/styles/{id}/use", { params: { path: { id } } })),
  find: async (q: string) => data(await api.GET("/references/styles/find", { params: { query: { q } } })),
  add: async (body: string, replace = false) =>
    data(await api.POST("/references/styles", { body: { body, replace } })),
  fetch: async (id: string) => data(await api.POST("/references/styles/fetch", { body: { id } })),
  remove: async (id: string) =>
    data(await api.DELETE("/references/styles/{id}", { params: { path: { id } } })),
  undo: async (id: string) =>
    data(await api.POST("/references/styles/{id}/undo", { params: { path: { id } } })),
  restore: async () => data(await api.POST("/references/styles/restore")),
};
