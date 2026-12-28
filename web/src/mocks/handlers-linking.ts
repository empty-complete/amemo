// Моки фонового связывания и истории связей: /maintenance — снимок синтетического режима службы
// (amemo.maintenance.status.synthetic), /link-proposals и /link-vetoes — пустая история. Тесты подставляют свои ответы.
import { HttpResponse, http } from "msw";
import type { MaintenanceProgress } from "../api/queries";
import type { components } from "../api/schema";
import type { MaintenanceChange } from "../features/maintenance/api";
import synthetic from "../features/maintenance/synthetic.json";
import { db } from "./db";
import { needsMock } from "./needs";

let state = structuredClone(synthetic.idle);

const SAMPLE = {
  proposal_id: "0193b7c2-5e1a-7d40-9f2e-0000000000f1",
  rel: "see_also",
  src: {
    ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000018",
    revision: 1,
    quote: "Нужен ли обогрев датчика В-2 зимой, если он обмерзает при влажности выше 90 %?",
    start: 0,
    end: 78,
  },
  dst: {
    ref: "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b",
    revision: 3,
    quote: "Погрешность влажности В-2 растёт при обмерзании чувствительного элемента",
    start: 0,
    end: 71,
  },
  reason:
    "Обе записи об одном датчике и одном условии — обмерзании; вопрос об обогреве продолжает наблюдение.",
  rules_version: "linking/1",
  origin: "linker",
  parent_id: null,
  state: "published",
  pending_reason: null,
  link_id: "ln-1",
  proposer_model: "claude-opus-5-5",
  proposer_model_source: "observed",
  created_at: "2026-12-04T03:30:00+00:00",
  decided_at: "2026-12-04T03:35:00+00:00",
  reviews: [
    {
      verdict: "accept",
      reason: "Переход объясним: общее условие, разные вопросы.",
      outcome: "applied",
      void_reason: null,
      reviewer_model: "claude-sonnet-5-5",
      reviewer_model_source: "observed",
      counter_id: null,
      link_id: "ln-1",
      created_at: "2026-12-04T03:33:00+00:00",
      finalized_at: "2026-12-04T03:35:00+00:00",
    },
  ],
};
export const resetMaintenance = () => {
  state = structuredClone(synthetic.idle);
  pass = null;
};

// Обход в моках: после POST /maintenance/run «читает» записи образца по одной в 0,9 с и предлагает связь
// каждой третьей — у кристалла Каталиста в режиме моков настоящие названия и настоящий ход, а не круг
const STEP_MS = 900;
let pass: { started: number; refs: { ref: string; label: string }[] } | null = null;
let lastPass: { finished: number; links: number; stopped?: boolean } | null = null;

function progress(): MaintenanceProgress {
  const idle = {
    running: false,
    run: null,
    phase: null,
    total: null,
    seen: 0,
    recent: [],
    events: [],
    proposed: null,
    last: lastPass
      ? {
          result: lastPass.stopped ? "partial" : "done",
          reasons: lastPass.stopped ? ["stopped"] : [],
          finished_at: new Date(lastPass.finished).toISOString(),
          proposed: { links: lastPass.links, groups: 0, other: 0, verdicts: 0 },
        }
      : null,
  };
  if (!pass) return idle;
  const total = pass.refs.length;
  const seen = Math.min(total, Math.floor((Date.now() - pass.started) / STEP_MS));
  const linked = pass.refs.slice(0, seen).filter((_, i) => i % 3 === 2);
  if (seen >= total) {
    lastPass = { finished: Date.now(), links: linked.length };
    pass = null;
    return { ...idle, last: progress().last };
  }
  const started = pass.started;
  const at = (i: number) => new Date(started + (i + 1) * STEP_MS).toISOString();
  return {
    running: true,
    run: {
      id: "0193b7c2-5e1a-7d40-9f2e-0000000000a1",
      role: "linker",
      started_at: new Date(pass.started).toISOString(),
    },
    phase: "reading",
    total,
    seen,
    recent: pass.refs.slice(Math.max(0, seen - 12), seen),
    events: pass.refs
      .slice(0, seen)
      .map((r, i) => ({ ...r, i }))
      .filter((r) => r.i % 3 === 2)
      .slice(-12)
      .map((r) => ({ id: `link:${r.i}`, ref: r.ref, label: r.label, outcome: "linked", at: at(r.i) })),
    proposed: { links: linked.length, groups: 0, other: 0, verdicts: 0 },
    last: idle.last,
  };
}

type Pass = components["schemas"]["MaintenancePass"];

/** «Журнал»: a pass that found something, an empty one, one that the person ended and one that could not begin. */
export function samplePasses(): Pass[] {
  const pass = (n: number, daysAgo: number, minutes: number, row: Partial<Pass>): Pass => {
    const begin = new Date();
    begin.setDate(begin.getDate() - daysAgo);
    begin.setHours(9, 12, 0, 0);
    return {
      id: `0193b7c2-5e1a-7d40-9f2e-0000000000e${n}`,
      started_at: begin.toISOString(),
      finished_at: new Date(begin.getTime() + minutes * 60_000).toISOString(),
      result: "done",
      reason: null,
      groups: [],
      tokens: null,
      partial: false,
      ...row,
    };
  };
  return [
    pass(1, 1, 3, { groups: [{ group: "linked", n: 4 }], tokens: 84_000 }),
    pass(2, 2, 2, { groups: [{ group: "typos", n: 5 }], tokens: 41_000 }),
    pass(3, 3, 0, {}),
    pass(4, 4, 1, { result: "stopped", tokens: 12_000 }),
    pass(5, 5, 0, { result: "failed", reason: "auth_required" }),
  ];
}

export const handlersLinking = [
  http.get("/api/v1/catalyst/consent", () => HttpResponse.json({ profile: false, epoch: 1 })),
  http.get("/api/v1/catalyst/memory", () =>
    HttpResponse.json({ profile: false, epoch: 1, items: [], legacy: [] }),
  ),
  http.get("/api/v1/maintenance", () => HttpResponse.json(state)),
  // служебная память Каталиста и заметки не по правилам: в образце — по одной
  http.get("/api/v1/maintenance/lessons", () =>
    HttpResponse.json({
      items: [
        {
          id: "0193a000-0000-7000-8000-0000000000aa",
          text: "Цитату давать текстом, без смещений.",
          origin: "pass",
          created_at: "2026-12-15T03:40:00+00:00",
        },
      ],
    }),
  ),
  http.delete("/api/v1/maintenance/lessons/:id", ({ params }) => HttpResponse.json({ deleted: params.id })),
  http.get("/api/v1/maintenance/notes", () =>
    HttpResponse.json({
      items: [
        {
          ref: "atm:0193a000-0000-7000-8000-0000000000bb",
          label: "Ошибка вызова инструмента",
          text: "amemo_link_propose отказал",
          problems: ["tool_name", "escape"],
          found_at: "2026-12-15T03:40:00+00:00",
        },
      ],
    }),
  ),
  http.post("/api/v1/maintenance/notes/:ref/move", ({ params }) =>
    HttpResponse.json({ ref: params.ref, status: "deprecated" }),
  ),
  http.post("/api/v1/maintenance/notes/:ref/keep", ({ params }) =>
    HttpResponse.json({ ref: params.ref, decision: "kept" }),
  ),
  http.put("/api/v1/maintenance", async ({ request }) => {
    const body = (await request.json()) as MaintenanceChange;
    if (body.tidies) {
      for (const row of needsMock.rows) if (row.kind === "tidy") needsMock.gone.add(row.key);
    }
    if (typeof body.enabled === "boolean") state.enabled = body.enabled;
    if (typeof body.allow_clarity === "boolean") state.allow_clarity = body.allow_clarity;
    if (typeof body.paused === "boolean") state.paused = body.paused;
    for (const key of ["when", "week_share", "offers"] as const)
      if (key in body) Object.assign(state, { [key]: body[key] });
    state.state = state.paused ? "paused" : state.enabled ? "idle" : "off";
    return HttpResponse.json(state);
  }),
  http.post("/api/v1/maintenance/run", () => {
    if (!pass)
      pass = {
        started: Date.now(),
        refs: db.records.slice(0, 18).map((r) => ({ ref: r.ref, label: String(r.label ?? r.ref) })),
      };
    return HttpResponse.json(state, { status: 202 });
  }),
  http.post("/api/v1/maintenance/stop", () => {
    const { running, proposed } = progress();
    if (running) {
      const at = new Date().toISOString();
      lastPass = { finished: Date.now(), links: proposed?.links ?? 0, stopped: true };
      pass = null;
      Object.assign(state.last_run, {
        started_at: at,
        finished_at: at,
        result: "partial",
        label: "The pass was stopped; the next one goes on from there.",
        reasons: ["stopped"],
        reason_labels: ["You stopped the pass; the next one goes on from there."],
      });
    }
    return HttpResponse.json(state);
  }),
  http.get("/api/v1/maintenance/progress", () => HttpResponse.json(progress())),
  http.get("/api/v1/maintenance/passes", () => HttpResponse.json({ items: samplePasses() })),
  // у записи образца «история» связь ln-1 прошла независимую проверку — для вида «Почему?» в режиме моков
  http.get("/api/v1/link-proposals", ({ request }) => {
    const atom = new URL(request.url).searchParams.get("atom");
    const items = atom === SAMPLE.dst.ref ? [SAMPLE] : [];
    return HttpResponse.json({ items, total: items.length });
  }),
  http.get("/api/v1/link-vetoes", () => HttpResponse.json({ items: [], total: 0 })),
];
