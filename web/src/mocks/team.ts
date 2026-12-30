// Team crystals in the mocks: connect (preview, join), the exchange of a connected crystal, the plan of turning
// synchronisation off or disconnecting, record states, publish, and the team section (through this amemo and on the
// team server). By default no crystal is connected; tests put one with connectTeam() and set its state.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db, newId } from "./db";

export const TEAM = "0193b7c2-0000-7000-8000-0000000000d1";
export const TEAM_NAME = "Метеостанция";
export const ME = "0193b7c2-0000-7000-8000-00000000a001";
export const DEVICE = "0193b7c2-0000-7000-8000-00000000d001";

const problem = (status: number, code: string, detail = code) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** A CrystalRemote with every field the contract requires. */
export function remote(over: Record<string, unknown> = {}) {
  return {
    name: "meteo",
    url: "https://team.example.org",
    role: "member",
    sync: true,
    busy: false,
    member: ME,
    device: DEVICE,
    state: "in_sync",
    error: null,
    unsent: 0,
    rejected: 0,
    diverged: 0,
    parked: 0,
    parked_reasons: [],
    incomplete: [],
    lost: 0,
    synced_at: "2026-12-14T09:00:00Z",
    ...over,
  };
}

type SyncRecord = {
  ref: string;
  label: string;
  state: "unsent" | "sent" | "rejected" | "diverged" | "lost";
  reason: string | null;
  item: string | null;
  issues?: { code: string; message: string }[];
};
type PublishRow = { ref: string; label: string; kind: string | null; person: boolean; refers?: string[] };

/** What the mock answers; tests change it. */
export const team = {
  about: null as string | null,
  chosen: [] as string[],
  links: [] as components["schemas"]["AboutLink"][],
  brought: true,
  records: [] as SyncRecord[],
  plan: null as null | Record<string, unknown>,
  /** records published from a personal crystal: «Хранить кратко» brings them home */
  home: 0,
  chain: [] as PublishRow[],
  /** what the record being published refers to directly */
  start: [] as string[],
  /** busy answers of GET /crystals before the first exchange is done (connect progress) */
  polls: 0,
  /** «Приглашают: все» of the server; null — an older server without /team/settings */
  passOn: false as boolean | null,
  members: [
    {
      uid: ME,
      name: "Анна",
      agent: "person:anna",
      role: "admin",
      joined_at: "2026-12-01T10:00:00Z",
      invited_by: null,
      removed_at: null,
      removed_by: null,
      tokens: 2,
    },
    {
      uid: "0193b7c2-0000-7000-8000-00000000a002",
      name: "Борис",
      agent: "person:boris",
      role: "member",
      joined_at: "2026-12-05T10:00:00Z",
      invited_by: ME,
      removed_at: null,
      removed_by: null,
      tokens: 1,
    },
  ] as Record<string, unknown>[],
  invitations: [
    {
      id: "0193b7c2-0000-7000-8000-00000000e001",
      role: "reader",
      member: null,
      created_by: ME,
      created_at: "2026-12-13T10:00:00Z",
      expires_at: "2099-12-20T10:00:00Z",
      used_at: null,
      used_by: null,
    },
  ] as Record<string, unknown>[],
  tokens: [
    {
      id: DEVICE,
      person: ME,
      device: "ноутбук",
      created_at: "2026-12-01T10:00:00Z",
      last_used_at: "2026-12-14T08:00:00Z",
      revoked_at: null,
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000d002",
      person: ME,
      device: "телефон",
      created_at: "2026-12-02T10:00:00Z",
      last_used_at: null,
      revoked_at: null,
    },
    {
      id: "0193b7c2-0000-7000-8000-00000000d003",
      person: "0193b7c2-0000-7000-8000-00000000a002",
      device: "рабочий",
      created_at: "2026-12-05T10:00:00Z",
      last_used_at: "2026-12-13T18:00:00Z",
      revoked_at: null,
    },
  ] as Record<string, unknown>[],
  log: [
    {
      id: 3,
      at: "2026-12-13T10:00:00Z",
      action: "invite",
      actor: ME,
      person: null,
      address: "203.0.113.7",
      detail: null,
    },
    {
      id: 2,
      at: "2026-12-05T10:00:00Z",
      action: "join",
      actor: "0193b7c2-0000-7000-8000-00000000a002",
      person: "0193b7c2-0000-7000-8000-00000000a002",
      address: "198.51.100.4",
      detail: null,
    },
    {
      id: 1,
      at: "2026-12-01T10:00:00Z",
      action: "team_init",
      actor: null,
      person: null,
      address: null,
      detail: null,
    },
  ] as Record<string, unknown>[],
};
const initial = JSON.stringify(team);
export function resetTeam() {
  Object.assign(team, JSON.parse(initial));
}

/** Put a connected team crystal into the mock base with this remote. */
export function connectTeam(over: Record<string, unknown> = {}) {
  const at = db.crystals.findIndex((c) => c.id === TEAM);
  const row = {
    id: TEAM,
    name: TEAM_NAME,
    main: false,
    created_at: "2026-12-14T09:00:00Z",
    remote: remote(over),
  };
  if (at >= 0) db.crystals[at] = row;
  else db.crystals.push(row);
}
const teamRow = () => db.crystals.find((c) => c.id === TEAM);
const setRemote = (over: Record<string, unknown>) => {
  const c = teamRow();
  if (c) c.remote = { ...(c.remote ?? remote()), ...over };
};

const NOT_TEAM = (id: unknown) =>
  id !== TEAM || !teamRow()?.remote
    ? problem(400, "nothing_connected", "this crystal is not connected")
    : null;

const shared = () => db.records.filter((row) => db.placement[row.ref] === TEAM);
const cards = () => ({ brought: team.brought, count: team.brought ? team.members.length : 0, closed: [] });
function about(): components["schemas"]["AboutPage"] {
  const rows = shared();
  const topics = [...new Set(rows.flatMap((r) => r.tags ?? []))];
  return {
    crystal: { id: TEAM, name: TEAM_NAME },
    about: team.about,
    chosen: team.chosen,
    topics: topics.map((tag) => ({ tag, name: tag, n: rows.filter((r) => r.tags?.includes(tag)).length })),
    owner: { uid: ME, name: db.person.name, id: db.key.id },
    url: "https://team.example.org",
    records: rows.length,
    role: "admin",
  };
}

function teamRoutes(prefix: string) {
  return [
    http.get(`${prefix}/authors`, () => HttpResponse.json({ authors: [] })),
    http.get(`${prefix}/people`, () => HttpResponse.json(cards())),
    http.put(`${prefix}/people`, async ({ request }) => {
      team.brought = ((await request.json()) as { brought: boolean }).brought;
      return HttpResponse.json(cards());
    }),
    http.get(`${prefix}/members`, () => HttpResponse.json({ members: team.members })),
    http.patch(`${prefix}/members/:uid`, async ({ params, request }) => {
      const { role } = (await request.json()) as { role: string };
      const m = team.members.find((x) => x.uid === params.uid);
      if (!m) return problem(404, "not_found");
      const admins = team.members.filter((x) => x.role === "admin" && !x.removed_at).length;
      if (m.role === "admin" && role !== "admin" && admins === 1) return problem(409, "last_admin");
      m.role = role;
      return HttpResponse.json(m);
    }),
    http.delete(`${prefix}/members/:uid`, ({ params, request }) => {
      const m = team.members.find((x) => x.uid === params.uid);
      if (!m) return problem(404, "not_found");
      const at = new Date().toISOString();
      m.removed_at = at;
      m.removed_by = ME;
      if (new URL(request.url).searchParams.get("chain") !== "1") return HttpResponse.json(m);
      // those who joined through them within 7 days, down the chain (team.chain), administrators not taken
      const since = Date.now() - 7 * 86_400_000;
      const taken: string[] = [];
      let edge = [m.uid as string];
      while (edge.length) {
        const next = team.members.filter(
          (x) => edge.includes(x.invited_by as string) && x.role !== "admin" && !x.removed_at,
        );
        for (const x of next)
          if (Date.parse(x.joined_at as string) > since) {
            x.removed_at = at;
            taken.push(x.uid as string);
          }
        edge = next.map((x) => x.uid as string);
      }
      return HttpResponse.json({ ...m, chain: taken });
    }),
    http.get(`${prefix}/settings`, () =>
      team.passOn === null ? problem(404, "not_found") : HttpResponse.json({ pass_on: team.passOn }),
    ),
    http.put(`${prefix}/settings`, async ({ request }) => {
      const { pass_on } = (await request.json()) as { pass_on: boolean };
      team.passOn = pass_on;
      return HttpResponse.json({ pass_on });
    }),
    http.post(`${prefix}/tokens`, async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      const id = newId("obj");
      team.tokens.unshift({
        id,
        person: ME,
        device: `Agent · ${name}`,
        created_at: new Date().toISOString(),
        last_used_at: null,
        revoked_at: null,
        via: DEVICE,
        key: null,
        agent: true,
        closed: false,
      });
      return HttpResponse.json(
        { token: "amt_mock-token-for-ai", token_id: id, name, device: `Agent · ${name}` },
        { status: 201 },
      );
    }),
    http.post(`${prefix}/tokens/revoke`, async ({ request }) => {
      const { tokens } = (await request.json()) as { tokens: string[] };
      const at = new Date().toISOString();
      const hit = team.tokens.filter((x) => tokens.includes(x.id as string));
      for (const tk of hit) Object.assign(tk, { revoked_at: at, closed: true });
      return HttpResponse.json({ tokens: hit, invitations_deleted: 0 });
    }),
    http.get(`${prefix}/invitations`, () => HttpResponse.json({ invitations: team.invitations })),
    http.post(`${prefix}/invitations`, async ({ request }) => {
      const body = (await request.json()) as { role?: string; member?: string };
      const id = newId("obj");
      const made = {
        id,
        role: body.member ? null : (body.role ?? "member"),
        member: body.member ?? null,
        created_by: ME,
        created_at: new Date().toISOString(),
        expires_at: "2099-12-21T10:00:00Z",
        used_at: null,
        used_by: null,
      };
      team.invitations.unshift(made);
      const code = "3f9a1c0e5b7d2a4c6e8f0a1b3c5d7e9f1a2b4c6d8e0f2a4b6c8d0e2f4a6b8c0d";
      return HttpResponse.json(
        { ...made, code, link: `https://team.example.org/join#${code}` },
        { status: 201 },
      );
    }),
    http.delete(`${prefix}/invitations/:iid`, ({ params }) => {
      team.invitations = team.invitations.filter((x) => x.id !== params.iid && x.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${prefix}/tokens`, ({ request }) => {
      const all = new URL(request.url).searchParams.get("all") === "true";
      return HttpResponse.json({
        tokens: all ? team.tokens : team.tokens.filter((x) => x.person === ME),
        device_invitations: [],
      });
    }),
    http.delete(`${prefix}/tokens/:tid`, ({ params }) => {
      const tk = team.tokens.find((x) => x.id === params.tid || x.id === params.id);
      if (!tk) return problem(404, "not_found");
      tk.revoked_at = new Date().toISOString();
      return HttpResponse.json(tk);
    }),
    http.get(`${prefix}/log`, () => HttpResponse.json({ entries: team.log })),
    // «Новые id» (net-6): nothing waits unless a test says so
    http.get(`${prefix}/ids`, () => HttpResponse.json({ waiting: [], same: [] })),
    // requests to join by a crystal link (net-14): none waits unless a test says so
    http.get(`${prefix}/asks`, () => HttpResponse.json({ asks: [] })),
  ];
}

export const handlersTeam = [
  http.get("/api/v1/crystals/:id/ontology", () => {
    const digest = db.show ? "a".repeat(64) : "sha256:sample";
    return HttpResponse.json({ generation: 1, digest, lock: {}, history: [] });
  }),
  http.get("/api/v1/crystals/:id/about", () => HttpResponse.json(about())),
  http.put("/api/v1/crystals/:id/about", async ({ request }) => {
    const body = (await request.json()) as { about?: string | null; topics?: string[] };
    if (body.about !== undefined) team.about = body.about;
    if (body.topics) team.chosen = body.topics;
    return HttpResponse.json(about());
  }),
  http.get("/api/v1/crystals/:id/about/links", () => HttpResponse.json(team.links)),
  http.post("/api/v1/crystals/:id/about/links", async ({ request }) => {
    const { label = null } = JSON.parse((await request.text()) || "{}") as { label?: string };
    const id = crypto.randomUUID();
    team.links.push({ id, label, created_at: new Date().toISOString(), closed_at: null });
    return HttpResponse.json({ id, label, code: crypto.randomUUID() }, { status: 201 });
  }),
  http.delete("/api/v1/crystals/:id/about/links/:lid", ({ params }) => {
    const row = team.links.find((r) => r.id === params.lid);
    if (row) row.closed_at = new Date().toISOString();
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("/api/v1/crystals/:id/far/recent", () => HttpResponse.json({ items: [] })),
  http.get("/api/v1/crystals/:id/far/records", () => {
    const items = shared().map(({ ref, label, kind_or_class: kind, recorded_at }) => ({
      wire: ref.slice(4),
      label,
      kind,
      recorded_at,
    }));
    return HttpResponse.json({ state: "fresh", items, total: items.length, next_cursor: null });
  }),
  http.get("/api/v1/crystals/:id/far/records/:wire", ({ params }) => {
    const wire = String(params.wire);
    const page = shared().some((row) => row.ref === `atm:${wire}`) ? db.views[`atm:${wire}`] : null;
    const crystal = { id: TEAM, name: TEAM_NAME };
    return HttpResponse.json({ crystal, wire, page, state: page ? "fresh" : "gone", kept: false });
  }),
  // the requests this person sent by a crystal link (net-14): the status bar asks on every page
  http.get("/api/v1/asks", () => HttpResponse.json({ asks: [] })),
  // «Назначить владельцем» (a20): nothing to sign here unless a test says so
  http.get("/api/v1/crystals/:id/about/owner", () => HttpResponse.json({ to: null })),
  http.post("/api/v1/remotes/preview", async ({ request }) => {
    const { url, code } = (await request.json()) as { url: string; code: string };
    if (/^http:\/\//i.test(url)) return problem(400, "not_https");
    if (!/^https:\/\/[^/\s]+$/i.test(url.replace(/\/$/, ""))) return problem(400, "bad_address");
    if (url.includes("down")) return problem(503, "unreachable");
    if (url.includes("not-amemo")) return problem(502, "bad_answer");
    if (code === "old") return problem(409, "server_old");
    if (code === "newer") return problem(409, "update_required");
    if (code.length < 8) return problem(403, "invitation_invalid");
    const held = teamRow()?.remote as { state?: string } | undefined;
    const stopped = ["revoked", "other_server", "history_changed", "format_newer", "detached"];
    return HttpResponse.json({
      url: url.replace(/\/$/, ""),
      crystal: { id: TEAM, name: TEAM_NAME },
      role: code.startsWith("r") ? "reader" : "member",
      label: TEAM_NAME,
      device: false,
      expires_at: "2099-12-21T10:00:00Z",
      name: "meteo",
      connected: !!held && !stopped.includes(held.state ?? ""),
      detached: !!held && stopped.includes(held.state ?? ""),
    });
  }),
  http.post("/api/v1/remotes", async ({ request }) => {
    const { label } = (await request.json()) as { label?: string };
    if (label && db.crystals.some((c) => c.id !== TEAM && c.name.toLowerCase() === label.toLowerCase()))
      return problem(409, "crystal_exists");
    connectTeam({ busy: true, state: null, synced_at: null });
    const c = teamRow();
    if (c && label) c.name = label;
    team.polls = 2;
    return HttpResponse.json(
      { name: "meteo", crystal: { id: TEAM, name: c?.name ?? TEAM_NAME }, role: "member" },
      { status: 201 },
    );
  }),
  // the first exchange ends after a couple of reads of the list (the progress the dialog shows)
  http.get("/api/v1/crystals", () => {
    if (team.polls > 0 && --team.polls === 0)
      setRemote({ busy: false, state: "in_sync", synced_at: new Date().toISOString() });
    return undefined;
  }),
  http.delete("/api/v1/crystals/:id/remote", ({ params }) => {
    const bad = NOT_TEAM(params.id);
    if (bad) return bad;
    setRemote({ state: "detached", sync: false });
    return HttpResponse.json({ name: "meteo", removed: true, token_revoked: true, copy_kept: true });
  }),
  http.get("/api/v1/crystals/:id/sync/plan", ({ params, request }) => {
    const bad = NOT_TEAM(params.id);
    if (bad) return bad;
    const action = new URL(request.url).searchParams.get("action") ?? "disable";
    const unsent = team.records.filter((r) => r.state === "unsent" || r.state === "rejected");
    return HttpResponse.json({
      name: "meteo",
      action,
      records: 12,
      unsent_count: unsent.length,
      unsent: unsent.map((r) => ({ ref: r.ref, label: r.label })),
      unsent_links: 0,
      move_required: action === "disable" && unsent.length > 0,
      home: team.home,
      removed: action === "disable" ? 12 - team.home - unsent.length : 0,
      homes:
        action === "disable" && team.home
          ? [{ crystal: db.crystals[0]?.id, name: db.crystals[0]?.name, count: team.home }]
          : [],
      copy_kept: action === "disconnect",
      blocked: null,
      ...(team.plan ?? {}),
    });
  }),
  http.get(
    "/api/v1/crystals/:id/sync/records",
    ({ params }) => NOT_TEAM(params.id) ?? HttpResponse.json({ records: team.records }),
  ),
  http.post("/api/v1/crystals/:id/sync", async ({ params, request }) => {
    const bad = NOT_TEAM(params.id);
    if (bad) return bad;
    const body = (await request.json()) as { action: string; confirm?: boolean; refs?: string[] };
    const r = teamRow()?.remote as { state?: string } | undefined;
    if (body.action === "now") {
      if (r?.state === "offline") {
        return problem(409, "needs_connection");
      }
      setRemote({ state: "in_sync", busy: false });
    }
    if (body.action === "enable") setRemote({ sync: true, state: "in_sync" });
    if (body.action === "disable") {
      if (!body.confirm) return problem(400, "confirm_required");
      team.records = [];
      team.home = 0;
      setRemote({ sync: false, state: null, unsent: 0 });
    }
    if (body.action === "resend")
      team.records = team.records.filter((x) => !(body.refs ?? []).includes(x.ref));
    if (body.action === "adopt_ontology") setRemote({ state: "in_sync", unsent: 0 });
    if (body.action === "resend_lost") {
      team.records = team.records.filter((x) => x.state !== "lost");
      setRemote({ lost: 0, state: "in_sync" });
    }
    return HttpResponse.json({ name: "meteo", state: "in_sync" });
  }),
  http.post("/api/v1/crystals/:id/publish/preview", async ({ params, request }) => {
    const bad = NOT_TEAM(params.id);
    if (bad) return bad;
    const { refs } = (await request.json()) as { refs: string[] };
    const chosen = new Set(refs);
    // the record being published refers to team.start; each chain row to its own refers
    const refersOf = (ref: string) => team.chain.find((c) => c.ref === ref)?.refers ?? team.start;
    const wanted = new Set([...chosen].flatMap(refersOf).filter((r) => !chosen.has(r)));
    return HttpResponse.json({
      name: "meteo",
      records: refs.map((r) => ({ ref: r, label: r, kind: "document", person: false })),
      missing: team.chain.filter((c) => wanted.has(c.ref)),
      chain: team.chain.filter((c) => !chosen.has(c.ref)),
      outgoing: [...refs, ...team.chain.filter((c) => !chosen.has(c.ref)).map((c) => c.ref)].map((ref, i) => {
        const row = team.chain.find((c) => c.ref === ref);
        const first = i === 0;
        return {
          record: ref,
          revision: null,
          body: {
            kind: row?.kind ?? "note",
            label: { ru: row?.label ?? "Погрешность" },
            text: { ru: "Ветер 7 м/с." },
          },
          removed: first ? ["provenance.import_path", "folder"] : [],
          refused: row?.person ? ["person_record"] : [],
          new_tags: first ? ["мачта"] : [],
          files: first
            ? [
                {
                  object: "obj:0193b7c2-0000-7000-8000-0000000f0f01",
                  name: "паспорт.pdf",
                  kind: "file",
                  media_type: "application/pdf",
                  url: "https://example.org/passport",
                  retrieved_at: null,
                },
              ]
            : [],
          links: first
            ? [
                {
                  rel: "see_also",
                  target: "atm:p3",
                  label: "Площадка",
                  note: "после бури",
                  qualifiers: { скорость: "7 м/с" },
                  confidence: 0.8,
                },
              ]
            : [],
          mentions: first ? [{ ref: "atm:p9", label: "Мой черновик", how: "title" }] : [],
          mentions_total: first ? 3 : 0,
          references: [],
          digest: `sha256:${ref}`,
        };
      }),
      digest: `sha256:${[...refs].sort().join(",")}`,
      digest_with_links: `sha256:links:${[...refs].sort().join(",")}`,
    });
  }),
  http.post("/api/v1/crystals/:id/publish", async ({ params, request }) => {
    const bad = NOT_TEAM(params.id);
    if (bad) return bad;
    const { refs, with_links, digest } = (await request.json()) as {
      refs: string[];
      with_links?: boolean;
      digest?: string;
    };
    // the click carries the digest of the preview that was shown (amemo.outgoing): another one moves nothing
    const sorted = [...refs].sort().join(",");
    if (digest !== (with_links ? `sha256:links:${sorted}` : `sha256:${sorted}`)) {
      return HttpResponse.json(
        { code: "version_moved", detail: "the text changed after the preview" },
        { status: 409 },
      );
    }
    const all = with_links ? [...refs, ...team.chain.map((c) => c.ref)] : refs;
    for (const ref of all) db.placement[ref] = TEAM;
    return HttpResponse.json({ name: "meteo", published: all });
  }),
  ...teamRoutes("/api/v1/crystals/:id/team"),
  ...teamRoutes("/api/v1/team"),
];
