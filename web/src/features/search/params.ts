import { z } from "zod";
import { SCOPES } from "./scope";

export const list = z.preprocess(
  (v) => (v == null ? [] : Array.isArray(v) ? v.map(String) : [String(v)]),
  z.array(z.string()),
);

/** Параметры поиска в URL: проверены схемой, переживают перезагрузку и ссылку. */
export const searchParams = z.object({
  q: z.preprocess((v) => (v == null ? "" : String(v)), z.string()),
  kind: list,
  status: list,
  limit: z.preprocess((v) => (v == null ? 10 : Number(v)), z.number().int().min(1).max(100).catch(100)),
  /** Whose records: all (default), mine or ai; applied by the service before ranking and the limit. */
  author: z.enum(SCOPES).catch("all"),
});
export type SearchParams = z.infer<typeof searchParams>;
