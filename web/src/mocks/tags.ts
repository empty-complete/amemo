// Tags in the mocks (spec 2026-12-21-amemo-tag-management-design): the count of records per tag and the rename or
// merge of a tag in every record, by the rules of amemo/tags.py. Texts are not rewritten here, only the tags.
import { HttpResponse, http } from "msw";
import { db } from "./db";

const problem = (status: number, code: string, detail: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** Tag → how many records carry it (a record counts once). */
export function tagCounts(rows = db.records) {
  const counts = new Map<string, number>();
  for (const r of rows) for (const t of new Set(r.tags ?? [])) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

const NAME = /^(?=[\p{N}_-]*\p{L})[\p{L}\p{N}_-]+$/u;
const swap = (tags: string[], from: string, to: string) => [
  ...new Set(tags.map((t) => (t === from ? to : t))),
];

export const handlersTags = [
  http.post("/api/v1/tags/rename", async ({ request }) => {
    const body = (await request.json()) as { from?: unknown; to?: unknown; merge?: unknown };
    if (typeof body.from !== "string" || typeof body.to !== "string" || !body.from || !body.to)
      return problem(400, "bad_request", "from and to are required");
    const from = body.from.normalize("NFC");
    const to = body.to.trim().replace(/^#+/, "").trim().normalize("NFC");
    const counts = tagCounts();
    if (!counts.has(from)) return problem(404, "tag_not_found", `no record carries the tag #${from}`);
    const done = { from, to, merged: false, changed: 0, links_retired: 0, skipped: [] as never[] };
    if (to === from) return HttpResponse.json(done);
    // the pool's spelling of the new name among the other tags: the same tag, else the most used one in another case
    const others = [...counts]
      .filter(([t]) => t !== from)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const target =
      others.find(([t]) => t === to)?.[0] ??
      others.find(([t]) => t.toLocaleLowerCase() === to.toLocaleLowerCase())?.[0];
    if (target === undefined && !(to.length <= 80 && NAME.test(to)))
      return problem(422, "tag_invalid", `#${to}: letters, digits, _ and - only`);
    if (target !== undefined && !/^[\p{L}\p{N}\p{M}_/-]+$/u.test(target))
      return problem(409, "tag_unwritable", `#${target} cannot be written as a hashtag`, {
        target: { tag: target, count: counts.get(target) },
      });
    if (target !== undefined && (body.merge !== true || to !== target))
      return problem(409, "tag_exists", `the tag #${target} already exists`, {
        // the mocks have no cloud crystals and no pending edits: every record with from changes
        target: { tag: target, count: counts.get(target), change: counts.get(from), stay: 0 },
      });
    const into = target ?? to;
    for (const r of db.records)
      if (r.tags?.includes(from)) {
        r.tags = swap(r.tags, from, into);
        const view = db.views[r.ref] as { payload?: { tags?: string[] } } | undefined;
        if (view?.payload?.tags) view.payload.tags = swap(view.payload.tags, from, into);
        done.changed += 1;
      }
    db.save();
    return HttpResponse.json({ ...done, to: into, merged: target !== undefined });
  }),
];
