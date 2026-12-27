// Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design): похожие под полем записи, предложенный
// объединённый текст, объединение, отмена и «это разные». Компоненты зовут только эти функции.
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, data } from "../client";
import type { components } from "../schema";

export type MergeProposal = components["schemas"]["MergeProposal"];
export type MergeResult = components["schemas"]["MergeResult"];
export type MergeText = {
  label?: Record<string, string>;
  aliases?: string[];
  summary_plain?: Record<string, string> | null;
  body?: Record<string, string> | null;
  description?: Record<string, string> | null;
};

export type ClearPair = components["schemas"]["MergeTarget"];

export const dup = {
  /** Явные пары очереди — одна группа на одно действие (H1 рецензии). */
  clear: () =>
    queryOptions({
      queryKey: ["duplicates-clear"],
      queryFn: async () => data(await api.GET("/duplicates/clear")),
    }),
  /** Действующие записи того же вида с тем же названием — подсказка под полем записи. */
  candidates: (kind: string, label: string, exclude?: string | null, crystal?: string | null) =>
    queryOptions({
      queryKey: ["duplicates", kind, label, exclude ?? null, crystal ?? null],
      enabled: !!kind && label.trim().length > 1,
      queryFn: async ({ signal }) =>
        data(
          await api.GET("/duplicates/candidates", {
            params: {
              query: {
                kind,
                label: label.trim(),
                ...(exclude ? { exclude } : {}),
                ...(crystal ? { crystal } : {}),
              },
            },
            signal,
          }),
        ),
      staleTime: 10_000,
      retry: false,
    }),
  /** Предложенный объединённый текст: остаётся survivor, вторая — retired. */
  preview: (survivor: string, retired: string) =>
    queryOptions({
      queryKey: ["merge-preview", survivor, retired],
      enabled: !!survivor && !!retired,
      queryFn: async () =>
        data(await api.GET("/merges/preview", { params: { query: { survivor, retired } } })),
    }),
};

export async function mergeRecords(body: {
  survivor: string;
  retired: string;
  text?: MergeText;
  review_item?: string;
  choices?: Record<string, "survivor" | "retired">;
}): Promise<MergeResult> {
  return data(await api.POST("/merges", { body: body as never }));
}

export async function undoMerge(id: string) {
  return data(await api.POST("/merges/{id}/undo", { params: { path: { id } } }));
}

export async function markDistinct(body: {
  a: string;
  b: string;
  reason?: string;
  review_item?: string;
  answer?: "edition";
  /** with answer edition: which value stays where the cards differ (the conflicts of the merge preview) */
  choices?: Record<string, "survivor" | "retired">;
  /** with choices: the card that stays, as the window showed it */
  survivor?: string;
}) {
  return data(await api.POST("/duplicates/distinct", { body }));
}

/** После объединения или отмены меняются обе записи, их связи, очередь, списки и карта — всё читается заново:
 * действие редкое, а частичный сброс легко забыл бы экран. */
export function refreshAfterMerge(qc: QueryClient) {
  void qc.invalidateQueries();
}

/** Когда запись создана — из её id (UUIDv7: первые 48 бит — миллисекунды); не UUIDv7 — null. Две записи с одним
 * названием различаются этим временем. */
export function createdAt(ref: string): string | null {
  const id = ref.replace(/^(atm|ent):/, "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id)) return null;
  const ms = Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Старшая из двух записей (id UUIDv7 растёт со временем создания) — по умолчанию она остаётся. */
export function older(a: string, b: string): string {
  const id = (r: string) => r.replace(/^(atm|ent):/, "");
  return id(a) <= id(b) ? a : b;
}

/** Объединить ровно показанные явные пары: пункт и его отпечаток из GET /duplicates/clear (D5 перепроверки). */
export async function mergeClear(items: { item: string; version: string }[]) {
  return data(await api.POST("/duplicates/clear/merge", { body: { items } }));
}

export async function withdrawDistinct(id: string) {
  return data(await api.POST("/duplicates/distinct/{id}/withdraw", { params: { path: { id } } }));
}

/** Отменить объединение, где запись retired — вторая: работает и на своей копии командного кристалла. */
export async function undoMergeOf(retired: string) {
  return data(await api.POST("/records/{ref}/merge/undo", { params: { path: { ref: retired } } }));
}

/** Найти дубликаты сейчас (G20): тот же обход, что у Каталиста; пары встают в очередь проверки. */
export async function scanDuplicates() {
  return data(await api.POST("/duplicates/scan"));
}
