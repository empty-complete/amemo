// The search window in the mocks (GET /find, amemo/find.py) on the sample base: records by the title and then by the
// words of their text, documents, tags. «ошибка» answers 503, as in GET /search.
import { delay, HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { byCrystal, unknownCrystal } from "./crystals";
import { db } from "./db";
import { documentRows, problem } from "./documents";
import { filterSummaries, ofAuthors, writtenSince } from "./handlers";
import { placeOf, textOf, wordsOf } from "./place";
import { tagCounts } from "./tags";

type S = components["schemas"];

const OUT = ["rejected", "deprecated", "superseded"];

function records(q: string, url: URL): S["FoundRecord"][] {
  const text = q.toLowerCase();
  const words = text.length > 1 ? wordsOf(text) : [];
  const steps: ((label: string, ref: string) => boolean)[] = [
    (label) => label === text,
    (label) => label.startsWith(text),
    (label) => label.includes(text),
    (label, ref) => words.length > 0 && words.every((word) => `${label} ${textOf(ref)}`.search(word) >= 0),
  ];
  const holds = ofAuthors(url.searchParams.getAll("author"));
  const rows = filterSummaries(db.records, url)
    .filter(writtenSince(url))
    .filter((r) => !OUT.includes(r.status) && holds(r.agent))
    .map((r) => ({ ...r, step: steps.findIndex((is) => is(r.label.toLowerCase(), r.ref)) }))
    .filter((r) => r.step >= 0)
    .sort((a, b) => a.step - b.step || b.recorded_at.localeCompare(a.recorded_at));
  return byCrystal(rows, url.searchParams.getAll("crystal")).map((r) => {
    const place = text && !r.label.toLowerCase().includes(text) ? placeOf(r.ref, r.label, words) : undefined;
    return {
      ref: r.ref,
      label: r.label,
      kind: r.kind_or_class,
      crystal: r.crystal,
      ...(r.value ? { value: r.value } : {}),
      ...(place ? { place } : {}),
    };
  });
}

/** The rows of the page «Документы». A chip narrows them by the card; the sample cards carry no tag and no date. */
function documents(q: string, url: URL, narrowed: boolean): S["FoundDocument"][] {
  const text = q.toLowerCase();
  const holds = ofAuthors(url.searchParams.getAll("author"));
  const rows = documentRows.listed
    .filter((r) => [r.label, r.name, r.author].some((v) => v?.toLowerCase().includes(text)))
    .map((r) => ({ ...r, ref: r.card ? `atm:${r.card}` : "" }));
  const none = url.searchParams.has("tag") || url.searchParams.has("since") || !holds("person:sample");
  const kept = narrowed ? rows.filter((r) => r.ref && !none) : rows;
  return byCrystal(kept, url.searchParams.getAll("crystal")).map((r) => ({
    id: r.id,
    label: r.label,
    type: r.name?.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? null,
    year: r.year,
    ...(r.ref ? { crystal: r.crystal } : {}),
  }));
}

export const handlersFind = [
  http.get("/api/v1/find", async ({ request }) => {
    await delay(120);
    const url = new URL(request.url);
    const unknown = unknownCrystal(url);
    if (unknown) return unknown;
    const all = (name: string) => url.searchParams.getAll(name).filter((value) => value && value !== "all");
    const q = (url.searchParams.get("q") ?? "").trim().replace(/\s+/g, " ");
    if (q === "ошибка") return problem(503, "db_unavailable");
    const kind = all("kind").length > 0;
    const narrowed = ["crystal", "author", "tag", "since"].some((name) => all(name).length > 0);
    const groups = all("in");
    const limit = Number(url.searchParams.get("limit") ?? 5);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    // one group without a question and a filter: its newest rows
    const only = (name: string) => groups.length === 1 && groups[0] === name;
    const newest = only("records") || only("documents");
    if ((!q && !kind && !narrowed && !newest) || (offset > 0 && groups.length !== 1))
      return problem(400, "bad_request");
    const asked = (name: string) => !groups.length || groups.includes(name);
    const page = <T>(rows: T[]) => ({
      items: rows.slice(offset, offset + limit),
      more: rows.length > offset + limit,
    });
    const out: S["Found"] = {};
    if (asked("records")) {
      const rows = records(q, url);
      const [first] = rows;
      if (q && first?.label.toLowerCase() === q.toLowerCase()) out.exact = first.ref;
      out.records = page(rows);
    }
    if (asked("documents") && (q || only("documents")) && !kind)
      out.documents = page(documents(q, url, narrowed));
    if (asked("tags") && q && !kind && !narrowed) {
      const start = q.replace(/^#+/, "").toLowerCase();
      const tags = [...tagCounts()].filter(([tag]) => tag.toLowerCase().startsWith(start));
      out.tags = page(tags.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag));
    }
    return HttpResponse.json(out);
  }),
];
