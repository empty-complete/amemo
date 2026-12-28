// His helpers and the style of his answers (/catalyst/team) and what he keeps about the person (/catalyst/memory and
// /maintenance/lessons), kept in memory as the service keeps them: a change is previewed and then applied, a note is
// changed over the revision that was read.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type Schemas = components["schemas"];
type Team = Schemas["TeamState"];
type Role = Schemas["CatalystTeamRole"];
type Change = Schemas["TeamChange"];
type Memory = Schemas["CatalystMemoryState"];
type Lesson = Schemas["CatalystLesson"];

const TEN = [
  "linker",
  "verifier",
  "reviewer",
  "librarian",
  "archivist",
  "analyst",
  "dialectician",
  "researcher",
  "profiler",
  "ontologist",
];
/** The connections a helper can be given. */
const CHOICES: Team["choices"] = [
  { id: "claude", client: "claude-code", model: "claude-opus-5-5", effort: null },
  { id: "claude", client: "claude-code", model: "claude-sonnet-5-5", effort: null },
  { id: "openai", client: "codex", model: "gpt-6.2-sol", effort: null },
];
/** The same for each of the ten (GET /catalyst/settings). */
export const helperChoices = () => Object.fromEntries(TEN.map((id) => [id, CHOICES]));
const STYLES: [string, string, string, string, string][] = [
  ["companion", "low", "friendly", "brief", "assistance"],
  ["explorer", "high", "curious", "balanced", "questions"],
  ["philosopher", "medium", "reflective", "detailed", "alternatives"],
  ["scholar", "low", "precise", "detailed", "sources"],
  ["curator", "medium", "practical", "balanced", "structure"],
];

const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

/** A helper as the list gives it: one of the ten by its id alone, an own one with its name and task. */
export function sampleHelper(id: string, own?: { name: string; task: string }): Role {
  return {
    id,
    name: own?.name ?? id,
    purpose: own?.task ?? `The purpose of ${id}`,
    instruction: own?.task ?? `The instruction of ${id}`,
    input: "A question",
    output: "A finding",
    example_input: "Compare two labels.",
    example_output: "The labels agree.",
    tools: [],
    sources: ["selection"],
    model: "inherit",
    effort: "inherit",
    alias: null,
    archived: false,
    connection_id: null,
    pinned: false,
    temporary: false,
    running: false,
    available: true,
    builtin: !own,
    task: null,
    archive_suggested: false,
    read_selected: false,
  };
}

/** The file of the helpers, as the service writes it. */
const fileOf = (team: Team) => {
  const own = team.roles.filter((r) => !r.builtin).map((r) => [r.id, { name: r.name, task: r.instruction }]);
  const tasks = team.roles.filter((r) => r.task !== null).map((r) => [r.id, r.task]);
  const parts = { roles: Object.fromEntries(own), tasks: Object.fromEntries(tasks) };
  return `${JSON.stringify({ format: "amemo.team/1", ...parts }, null, 2)}\n`;
};

export function catalystTeam(own: Role[] = []) {
  const team: Team = {
    generation: 0,
    head: null,
    roles: [...["catalyst", ...TEN].map((id) => sampleHelper(id)), ...own],
    styles: STYLES.map(([id, initiative, tone, detail, focus]) => ({
      id,
      builtin: true,
      initiative,
      tone,
      detail,
      focus,
    })),
    style: "companion",
    language: "system",
    choices: CHOICES,
    file: "",
    history: [],
  };
  const previews = new Map<string, Change>();
  const answer = () => HttpResponse.json({ ...team, file: fileOf(team) });
  const patch = (id: string, part: Partial<Role>) => {
    team.roles = team.roles.map((r) => (r.id === id ? { ...r, ...part } : r));
  };
  const apply = (change: Change) => {
    if (change.action === "select") Object.assign(team, change.data);
    if (change.action === "style") {
      const base = team.styles.find((s) => s.id === change.data.base) ?? team.styles[0];
      if (!base) return;
      const id = base.builtin ? `style-${team.generation}` : base.id;
      const next = { ...base, ...change.data.patch, id, builtin: false };
      team.styles = [...team.styles.filter((s) => s.id !== id), next];
      team.style = id;
    }
    if (change.action === "local") patch(change.data.id, change.data.patch);
    if (change.action === "task") patch(change.data.id, { task: change.data.task });
    if (change.action === "remove") team.roles = team.roles.filter((r) => r.id !== change.data.id);
    if (change.action === "role") {
      const { role, edit, local } = change.data;
      const was = team.roles.find((r) => r.id === role.id);
      const own = sampleHelper(role.id, { name: role.name, task: role.instruction });
      const next = { ...own, ...was, ...role, ...local };
      team.roles = edit ? team.roles.map((r) => (r.id === role.id ? next : r)) : [...team.roles, next];
    }
    if (change.action === "file") {
      const read = JSON.parse(change.data.file) as {
        roles: Record<string, { name: string; task: string }>;
        tasks: Record<string, string>;
      };
      team.roles = [
        ...team.roles.filter((r) => r.builtin).map((r) => ({ ...r, task: read.tasks[r.id] ?? null })),
        ...Object.entries(read.roles).map(([id, helper]) => sampleHelper(id, helper)),
      ];
    }
  };
  const url = "/api/v1/catalyst/team";
  return [
    http.get(url, answer),
    http.post(`${url}/preview`, async ({ request }) => {
      const change = (await request.json()) as Change;
      if (change.generation !== team.generation) return problem(409, "team_changed");
      const id = crypto.randomUUID();
      previews.set(id, change);
      return HttpResponse.json({
        id,
        fingerprint: id,
        generation: team.generation,
        summary: change.action,
        action: change.action,
        before: {},
        files: {},
        matches: [],
        local: {},
        control: null,
        remote: null,
        temporary: null,
      });
    }),
    http.post(`${url}/apply`, async ({ request }) => {
      const change = previews.get(((await request.json()) as { id: string }).id);
      if (!change || change.generation !== team.generation) return problem(409, "team_changed");
      apply(change);
      team.generation += 1;
      return answer();
    }),
  ];
}

export type Remembered = { notes?: string[]; rules?: string[]; lessons?: string[]; about?: boolean };

/** Each text is a day older than the one before it. */
export function catalystMemory({ notes = [], rules = [], lessons = [], about = false }: Remembered = {}) {
  const day = (n: number) => new Date(Date.now() - (n + 1) * 86_400_000).toISOString();
  const item = (purpose: Memory["items"][number]["purpose"], note: string, n: number) => {
    const tail = `${purpose === "agreement" ? "d1" : "d0"}${String(n).padStart(2, "0")}`;
    const ref = `atm:0193b7c2-5e1a-7d40-9f2e-00000000${tail}`;
    return { ref, revision: 1, label: note, note, purpose, at: day(n), partition: "", sources: [] };
  };
  let consent = { profile: about, epoch: 1 };
  let items: Memory["items"] = [
    ...notes.map((text, n) => item("observation", text, n)),
    ...rules.map((text, n) => item("agreement", text, n)),
  ];
  let learnt = lessons.map((text, n): Lesson => {
    const id = `0193a000-0000-7000-8000-0000000000${String(n + 10)}`;
    return { id, text, origin: "pass", created_at: day(n) };
  });
  return [
    http.get("/api/v1/catalyst/consent", () => HttpResponse.json(consent)),
    http.get("/api/v1/catalyst/memory", () => HttpResponse.json({ ...consent, items, legacy: [] })),
    http.put("/api/v1/catalyst/memory", async ({ request }) => {
      const { profile } = (await request.json()) as { profile: boolean };
      consent = { profile, epoch: consent.epoch + 1 };
      return HttpResponse.json(consent);
    }),
    http.post("/api/v1/catalyst/memory", async ({ request }) => {
      const { text } = (await request.json()) as { text: string };
      const rule = { ...item("agreement", text, items.length + 50), at: new Date().toISOString() };
      items = [...items, rule];
      return HttpResponse.json({ ref: rule.ref, revision: 1, label: text });
    }),
    http.post("/api/v1/catalyst/memory/:atom", async ({ params, request }) => {
      const body = (await request.json()) as { action: string; revision: number; text?: string };
      const kept = items.find((x) => x.ref === `atm:${params.atom}`);
      if (!kept) return problem(404, "not_found");
      if (kept.revision !== body.revision) return problem(409, "stale_revision");
      if (body.action !== "correct") items = items.filter((x) => x !== kept);
      else {
        const text = body.text ?? "";
        const at = new Date().toISOString();
        const next = { ...kept, note: text, label: text, revision: kept.revision + 1, at };
        items = items.map((x) => (x === kept ? next : x));
      }
      return HttpResponse.json({ updated: true });
    }),
    http.get("/api/v1/maintenance/lessons", () => HttpResponse.json({ items: learnt })),
    http.delete("/api/v1/maintenance/lessons/:id", ({ params }) => {
      learnt = learnt.filter((x) => x.id !== params.id);
      return HttpResponse.json({ deleted: params.id });
    }),
  ];
}
