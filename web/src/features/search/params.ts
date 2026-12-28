import { z } from "zod";
import { programOf } from "../../ui/format";
import { crystalParam } from "../crystals/choice";

export const list = z.preprocess(
  (v) => (v == null ? [] : Array.isArray(v) ? v.map(String) : [String(v)]),
  z.array(z.string()),
);

/** Whose records, as the filter by author takes it: a part of them or one writer. */
const AUTHOR = /^(mine|agents|keeper|others)$|^(person|model):[a-z0-9_.-]+$/;
/** Undefined — the address does not say; «all» and what nobody knows — everybody. */
function authors(v: unknown) {
  if (v == null) return undefined;
  const words = (Array.isArray(v) ? v : [v]).flatMap((x) => String(x).split(","));
  // «ai» is in older addresses: agents and the keeper together
  const ids = words.flatMap((x) => {
    if (x === "ai") return ["agents", "keeper"];
    return AUTHOR.test(x) ? [programOf(x)] : [];
  });
  return [...new Set(ids)];
}

/** Параметры поиска в URL: проверены схемой, переживают перезагрузку и ссылку. */
export const searchParams = z.object({
  q: z.preprocess((v) => (v == null ? "" : String(v)), z.string()),
  /** Ids (GET /crystals): any of them; without them — every crystal. */
  crystal: list.transform((ids) => ids.filter((id) => crystalParam.parse(id))),
  kind: list,
  /** All of them. */
  tag: list,
  /** The last change, a word of PERIODS. */
  period: z
    .string()
    .regex(/^(today|week|month|year)$/)
    .optional()
    .catch(undefined),
  /** An old address cannot leave an invisible filter on the results. */
  status: list.transform((): string[] => []),
  limit: z.preprocess((v) => (v == null ? 20 : Number(v)), z.number().int().min(1).max(100).catch(100)),
  /** An address that names authors sets the choice of the whole program, then forgets them: find/authors.ts. */
  author: z.preprocess(authors, z.array(z.string()).optional()),
});
export type SearchParams = z.infer<typeof searchParams>;
