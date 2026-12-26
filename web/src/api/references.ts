// Список литературы (литература 8.4, lit-23b): стили для меню и сам список.
import { api, data } from "./client";
import type { components } from "./schema";

export type ReferenceList = components["schemas"]["ReferenceList"];
export type ReferenceStyle = components["schemas"]["ReferenceStyle"];
/** Откуда карточки: выбранные записи, папка или тег. */
export type ReferenceSource = { refs: string[] } | { folder: string } | { tag: string };

export const referenceApi = {
  styles: async () => data(await api.GET("/references/styles")),
  list: async (source: ReferenceSource, style: string, order: "cited" | "alpha", language: "en" | "ru") =>
    data(await api.POST("/references/list", { body: { ...source, style, order, language } })),
};
