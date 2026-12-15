// «Новое», отметка «прочитано» и виды записей кристалла в моках (спецификация 2026-12-14-amemo-team-screens-design).
// По умолчанию «Нового» нет и кристалл принимает любые виды; тесты подставляют события и список через teamWorkMock.
import { HttpResponse, http } from "msw";

type Event = {
  event: "created" | "superseded" | "divergence" | "question_closed";
  kind: string;
  ref: string;
  label: string | null;
  by: { uid: string | null; name: string | null; agent: string | null };
  at: string;
  related?: { ref: string; label: string | null } | null;
};

const state = {
  news: new Map<string, { events: Event[]; offline?: boolean; mark?: string | null }>(),
  reads: [] as { crystal: string; up_to?: string }[],
  kinds: new Map<string, { allowed: string[] | null; team?: boolean }>(),
  counts: {} as Record<string, number>,
  kindGets: [] as boolean[],
  chains: new Map<string, { before: unknown[]; after: unknown[] }>(),
  chainGets: 0,
  puts: [] as { crystal: string; allowed: string[]; changed_at?: string | null }[],
};

export const teamWorkMock = {
  state,
  reset() {
    state.news.clear();
    state.reads = [];
    state.kinds.clear();
    state.counts = {};
    state.puts = [];
    state.kindGets = [];
    state.chains.clear();
    state.chainGets = 0;
  },
};

const view = (crystal: string) => {
  const k = state.kinds.get(crystal);
  const allowed = k?.allowed ?? null;
  return {
    crystal,
    restricted: allowed !== null,
    stored: allowed !== null,
    allowed,
    personal: ["person"],
    team: !!k?.team,
    changed_at: null,
    upgraded_at: null,
    defaults: { allowed: ["decision", "deviation", "question", "note"], personal: ["person"] },
    counts: state.counts,
  };
};

export const handlersTeamWork = [
  http.get("/api/v1/records/:ref/replacements", ({ params }) => {
    state.chainGets++;
    const ref = String(params.ref);
    return HttpResponse.json({ ref, ...(state.chains.get(ref) ?? { before: [], after: [] }) });
  }),
  http.get("/api/v1/crystals/:id/news", ({ params, request }) => {
    const id = String(params.id);
    const url = new URL(request.url);
    const all = url.searchParams.get("all") === "true";
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const n = state.news.get(id);
    const every = n?.events ?? [];
    const events = every.filter(
      (e) => all || e.event !== "created" || ["decision", "deviation", "question"].includes(e.kind),
    );
    return HttpResponse.json({
      crystal: id,
      all,
      topic: null,
      unread: events.length,
      unread_all: n?.offline ? events.length : every.length,
      events: events.slice(0, limit).map((e) => ({ related: null, ...e })),
      cursor: n?.offline ? "" : "42",
      mark: n?.mark ?? null,
      ...(n?.offline ? { offline: true, fetched_at: "2026-12-14T08:00:00Z" } : {}),
    });
  }),
  http.post("/api/v1/crystals/:id/read", async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as { up_to?: string };
    state.reads.push({ crystal: String(params.id), up_to: body.up_to });
    state.news.delete(String(params.id));
    return HttpResponse.json({ crystal: String(params.id), mark: body.up_to ?? null });
  }),
  http.get("/api/v1/crystals/:id/kinds", ({ params, request }) => {
    state.kindGets.push(new URL(request.url).searchParams.get("counts") === "true");
    const { counts, ...rest } = view(String(params.id));
    return HttpResponse.json(
      new URL(request.url).searchParams.get("counts") === "true" ? { ...rest, counts } : rest,
    );
  }),
  http.put("/api/v1/crystals/:id/kinds", async ({ params, request }) => {
    const body = (await request.json()) as { allowed: string[]; changed_at?: string | null };
    const id = String(params.id);
    state.puts.push({ crystal: id, allowed: body.allowed, changed_at: body.changed_at });
    state.kinds.set(id, { allowed: body.allowed, team: state.kinds.get(id)?.team });
    return HttpResponse.json(view(id));
  }),
];
