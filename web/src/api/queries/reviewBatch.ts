// Групповое принятие рекомендаций Каталиста (служба: amemo/review_batch.py): список, применение, отмена.
import { api, data } from "../client";
import type { components } from "../schema";

type Reason = components["schemas"]["ReviewReason"];

export const reviewBatchApi = {
  /** Что примет «Принять уверенные» в этой причине при тех же фильтрах. */
  preview: async (reason: string, crystal?: string, folder?: string) =>
    data(
      await api.GET("/review/batch", {
        params: { query: { reason: reason as Reason, crystal, folder } },
      }),
    ),
  apply: async (items: { item: string; recommendation: string }[], reason: string) =>
    data(await api.POST("/review/batch", { body: { items, reason } })),
  undo: async (id: string) => data(await api.POST("/review/batch/{id}/undo", { params: { path: { id } } })),
};

/** После группового решения или его отмены перечитать очередь и затронутые записи. */
export const BATCH_KEYS = [
  "review-items",
  "review-item",
  "review-stats",
  "base",
  "record",
  "records",
  "changes",
  "tags",
];
