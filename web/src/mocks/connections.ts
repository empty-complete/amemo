import { delay, HttpResponse, http } from "msw";
import type { components, operations } from "../api/schema";
import { cloudMock } from "./access";
import { db } from "./db";

type Connections = components["schemas"]["Connections"];
type Row = components["schemas"]["ConnectionRow"];
type Family = components["schemas"]["ConnectionFamily"];
type Place = components["schemas"]["ConnectionPlace"];
type Result = components["schemas"]["ConnectionResult"];
type Connect = operations["connectPrograms"]["requestBody"]["content"]["application/json"];
type Grant = components["schemas"]["CloudGrant"];

const base = {
  problems: [],
  detail: null,
  plugin_version: null,
  plugin_api: null,
  amemo_version: "0.1.0.dev0",
  last_seen: null,
  actions: [],
  reason: null,
  way: null,
  conflict: null,
  paste: null,
  write: null,
} satisfies Partial<Row>;

const rows = (): Row[] => [
  {
    ...base,
    id: "claude-code",
    name: "Claude Code",
    kind: "agent",
    installed: true,
    state: "connected",
    way: "plugin",
    plugin_version: "0.1.0.dev0",
    plugin_api: 2,
    last_seen: "2026-12-15T09:12:00+00:00",
    actions: ["check", "disconnect"],
  },
  {
    ...base,
    id: "claude-desktop",
    name: "Claude Desktop",
    kind: "agent",
    installed: true,
    state: "not_connected",
    actions: ["connect"],
  },
  {
    ...base,
    id: "codex",
    name: "Codex",
    kind: "agent",
    installed: true,
    state: "broken",
    way: "command",
    problems: ["two_servers"],
    detail: "config.toml: duplicate key mcp_servers.amemo",
    actions: ["fix"],
    conflict: {
      theirs: '[mcp_servers.amemo]\ncommand = "C:\\\\old\\\\amemo.exe"',
      ours: '[mcp_servers.amemo]\ncommand = "amemo"',
      hash: "sha256:shown",
    },
  },
  {
    ...base,
    id: "cursor",
    name: "Cursor",
    kind: "agent",
    installed: true,
    state: "not_connected",
    actions: ["connect"],
  },
  { ...base, id: "gemini", name: "Gemini CLI", kind: "agent", installed: false, state: "not_installed" },
  { ...base, id: "kimi", name: "Kimi Code", kind: "agent", installed: false, state: "not_installed" },
  {
    ...base,
    id: "chatgpt",
    name: "ChatGPT",
    kind: "cloud",
    installed: true,
    state: "unavailable",
    reason: "needs_cloud",
  },
];

/** A WSL distribution of the sample: what is inside, and whether the person has pressed «Проверить» for it. */
type Distro = {
  name: string;
  inside: string[];
  looked?: boolean;
  known?: string[];
  seen?: Record<string, string>;
  waiting?: string[];
  conflicts?: Record<string, NonNullable<Place["conflict"]>>;
};
type Lookup = components["schemas"]["ConnectionsLook"]["reason"];
type State = Omit<Connections, "families" | "connect_all"> &
  Partial<Pick<Connections, "families" | "connect_all">>;
/** What the sample knows besides the rows. fail — programs whose connection is refused; look — why wsl.exe is not
 * reached; busy — places that are being connected now. */
type Around = { distros?: Distro[]; fail?: string[]; look?: Lookup; busy?: string[] };

const DEBIAN: Distro = { name: "Debian", inside: ["claude-code", "codex"] };
const NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

let st: State;
let around: Required<Around>;
let refused: Record<string, string> = {};
export const resetConnections = (over: Partial<Connections> = {}, more: Around = {}) => {
  around = { distros: [{ ...DEBIAN }], fail: [], look: null, busy: [], ...more };
  refused = {};
  st = {
    amemo_version: "0.1.0.dev0",
    plugin_api: 2,
    min_plugin_api: 2,
    wizard_due: false,
    autostart: null,
    checked_at: "2026-12-15T10:00:00+03:00",
    programs: rows(),
    ...over,
  };
};
resetConnections();

/** The page «Приложения» in its states: spread one into resetConnections(...SAMPLES.waiting()). */
export const SAMPLES = {
  usual: (): [Partial<Connections>, Around] => [{}, {}],
  show: (wizard_due: boolean): [Partial<Connections>, Around] => {
    const checked_at = new Date().toISOString();
    const programs = rows().map((r): Row => {
      if (r.id === "claude-code") return { ...r, last_seen: checked_at };
      if (r.id !== "codex") return r;
      return {
        ...base,
        id: r.id,
        name: r.name,
        kind: r.kind,
        installed: true,
        state: "not_connected",
        actions: ["connect"],
      };
    });
    const distro = {
      name: "Debian",
      inside: ["claude-code"],
      looked: true,
      seen: { "claude-code": checked_at },
    };
    return [{ programs, checked_at, wizard_due }, { distros: [distro] }];
  },
  /** Nothing is found: only the sites stay. */
  empty: (): [Partial<Connections>, Around] => [
    {
      programs: rows().map((r) =>
        r.kind === "cloud"
          ? r
          : { ...base, id: r.id, name: r.name, kind: r.kind, installed: false, state: "not_installed" },
      ),
    },
    { distros: [] },
  ],
  /** All is written, nothing has called yet; one is being connected. */
  waiting: (): [Partial<Connections>, Around] => [
    {
      programs: rows().map((r) =>
        r.kind === "cloud" || !r.installed ? r : { ...connected(r), last_seen: null },
      ),
    },
    { distros: [{ ...DEBIAN, looked: true, waiting: DEBIAN.inside }], busy: ["cursor"] },
  ],
  /** Settings that cannot be read, and presses that are refused. */
  failed: (): [Partial<Connections>, Around] => [
    {
      programs: rows().map((r) =>
        r.id === "codex"
          ? { ...r, problems: [], conflict: null, detail: "config.toml: not TOML (line 41)" }
          : r,
      ),
    },
    { fail: ["claude-desktop", "cursor"], look: "timeout" },
  ],
};

const FAMILIES: [Family["id"], string[]][] = [
  ["claude", ["claude-code", "claude-desktop", "claude-web"]],
  ["chatgpt", ["codex", "chatgpt"]],
  ["others", ["cursor", "vscode", "opencode", "gemini", "kimi"]],
];
const SITES: Record<string, { name: string; hosts: string[] }> = {
  "claude-web": { name: "Claude (claude.ai)", hosts: ["claude.ai", "claude.com"] },
  chatgpt: { name: "ChatGPT", hosts: ["chatgpt.com", "openai.com"] },
};

const place = (over: Pick<Place, "id" | "kind" | "name"> & Partial<Place>): Place => ({
  program: null,
  state: "not_connected",
  where: null,
  outside: false,
  does: null,
  action: null,
  menu: [],
  reason: null,
  detail: null,
  last_seen: null,
  write: null,
  grants: [],
  conflict: null,
  step: null,
  note: null,
  ...over,
});

const inMenu = (r: Row): Place["menu"] =>
  (["check", "crystals", "disconnect"] as const).filter((x) => x === "crystals" || r.actions.includes(x));

/** A place of this computer from its row, as families._local of the service. */
function local(r: Row, windows: boolean): Place {
  const does = r.id === "claude-code" ? "plugin" : r.id === "vscode" ? "ask" : "settings";
  const where = windows ? "Windows" : null;
  const own = { id: r.id, program: r.id, kind: "local", name: r.name, where, does } as const;
  const last_seen = r.last_seen;
  if (around.busy.includes(r.id)) return place({ ...own, state: "connecting", last_seen });
  if (r.conflict)
    return place({ ...own, state: "choose", action: "choose", reason: "two_servers", conflict: r.conflict });
  if (r.state === "manual_entry") {
    const step = { kind: "paste", text: r.paste ?? "", file: "C:\\Users\\me\\mcp.json" } as const;
    return place({ ...own, state: "step", action: "show", reason: "by_hand", step });
  }
  if (r.state === "broken")
    return place({ ...own, state: "failed", action: "retry", reason: "unreadable", detail: r.detail });
  if (r.state === "not_connected") {
    const detail = refused[r.id];
    return detail === undefined
      ? place({ ...own, action: "connect" })
      : place({ ...own, state: "failed", action: "retry", reason: "no_write", detail });
  }
  if (r.state === "old_version" && r.way === "upload")
    return place({ ...own, state: "failed", reason: "old_plugin", menu: inMenu(r), last_seen });
  const old = r.actions.includes("update_plugin");
  const reason = old ? "old_plugin" : r.actions.includes("fix") ? "parts" : null;
  return place({
    ...own,
    state: r.state === "connected" || last_seen ? "connected" : "waiting",
    action: reason && "repair",
    menu: inMenu(r),
    reason,
    detail: reason && r.detail,
    last_seen,
  });
}

const inWsl = (program: string, d: Distro) => {
  const exe = "C:\\Program Files\\amemo\\amemo.exe";
  const run = `"$(wslpath '${exe}')" mcp --agent model:${program} --place wsl:${d.name}`;
  const claude = "claude mcp add --transport stdio --scope user amemo --";
  return program === "codex" ? `codex mcp add amemo -- ${run}` : `${claude} ${run}`;
};

const knownIn = (d: Distro) => (d.looked ? d.inside : (d.known ?? []));

/** The places of one program in the distributions where it is known to be. */
function inside(program: string): Place[] {
  return around.distros.flatMap((d) => {
    const last_seen = d.seen?.[program] ?? null;
    const waiting = d.waiting?.includes(program);
    if (!last_seen && !waiting && !knownIn(d).includes(program)) return [];
    const name = NAMES[program] ?? program;
    const id = `${program}@wsl:${d.name}`;
    const own = { id, program, kind: "wsl", name, where: d.name, does: "settings" } as const;
    if (around.busy.includes(id)) return place({ ...own, state: "connecting" });
    const menu: Place["menu"] = ["look", "crystals", "disconnect"];
    if (last_seen || waiting)
      return place({ ...own, state: last_seen ? "connected" : "waiting", menu, last_seen });
    const conflict = d.conflicts?.[program];
    if (conflict && refused[id])
      return place({ ...own, state: "choose", action: "choose", conflict, reason: "other_entry" });
    const out = place({ ...own, action: "connect", menu: ["look"] });
    const detail = refused[id];
    if (!detail) return out;
    const step = { kind: "command", text: inWsl(program, d), file: null } as const;
    return place({ ...out, does: "command", state: "step", action: "show", step, reason: "refused", detail });
  });
}

/** Distributions whose programs are not known. */
const unknown = (): Place[] =>
  around.distros
    .filter((d) => !Object.keys(d.seen ?? {}).length && !d.waiting?.length && !knownIn(d).length)
    .map((d) => {
      const reason = d.looked ? "nothing_found" : null;
      const own = { id: `wsl:${d.name}`, kind: "wsl", name: d.name, where: d.name } as const;
      return place({ ...own, state: "unchecked", does: "look", action: "look", reason });
    });

/** Accesses of the sample while its internet address is what GET /cloud-access says (families._given, _site). */
function given(own: Place, grants: Grant[], restored: Grant[]): Place {
  const list = grants.length ? grants : restored;
  const { state, detail } = cloudMock.now();
  const waits = state === "starting" || state === "needs_sign_in" || state === "needs_approval";
  if (!list.length) {
    if (waits) return { ...own, state: "connecting", reason: "address_wait" };
    if (state !== "error") return { ...own, action: "connect" };
    return { ...own, state: "failed", action: "retry", reason: "address_down", detail };
  }
  const all = { ...own, grants: list.map((g) => g.id), write: list.some((g) => g.write) };
  if (!grants.length) return { ...all, state: "restored", action: "renew", menu: ["disconnect"] };
  const used = grants.map((g) => g.last_used_at ?? "").sort();
  const last_seen = used.at(-1) || null;
  const live = { ...all, menu: ["crystals", "disconnect"] as Place["menu"], last_seen };
  if (grants.every((g) => g.outdated))
    return { ...live, state: "failed", action: "renew", reason: "address_changed" };
  if (own.outside && state === "off")
    return { ...live, action: "connect", reason: "address_closed", does: "address" };
  if (own.outside && state === "error")
    return { ...live, state: "failed", action: "retry", reason: "address_down", does: "address", detail };
  if (own.outside && waits) return { ...live, state: "connecting", reason: "address_wait" };
  return { ...live, state: last_seen ? "connected" : "waiting" };
}

const returnsTo = (g: Grant, hosts: string[]) =>
  hosts.some((h) => g.redirect_host === h || g.redirect_host?.endsWith(`.${h}`));

function site(id: string): Place {
  const { name, hosts } = SITES[id] ?? { name: id, hosts: [] };
  const own = place({ id, program: id, kind: "site", name, outside: true, does: "address" });
  const mine = (list: Grant[]) => list.filter((g) => returnsTo(g, hosts));
  return given(own, mine(db.access.grants), mine(db.access.restored));
}

function accesses(): Place[] {
  const known = Object.values(SITES).flatMap((s) => s.hosts);
  const one = (g: Grant) => {
    const kind = g.kind === "key" ? "key" : "sign_in";
    const id = `${kind === "key" ? "key" : "grant"}:${g.id}`;
    const note = g.name_unverified ? "unverified" : null;
    const outside = kind === "sign_in" || g.outside;
    return place({ id, kind, name: g.client_name, where: g.redirect_host, outside, note });
  };
  const rest = (list: Grant[]) => list.filter((g) => !returnsTo(g, known));
  return [
    ...rest(db.access.grants).map((g) => given(one(g), [g], [])),
    ...rest(db.access.restored).map((g) => given(one(g), [], [g])),
  ];
}

/** The answer of the service: families worked out of the rows, unless a test names them itself. */
function answer(): Connections {
  const places = (id: string): Place[] => {
    if (SITES[id]) return [site(id)];
    const near = inside(id);
    const row = st.programs.find((r) => r.id === id);
    return [...(row?.installed ? [local(row, near.length > 0)] : []), ...near];
  };
  const all: [Family["id"], Place[]][] = [
    ...FAMILIES.map(([id, programs]): [Family["id"], Place[]] => [id, programs.flatMap(places)]),
    ["access", accesses()],
    ["wsl", unknown()],
  ];
  const families = all
    .filter(([, list]) => list.length > 0)
    .map(([id, list]) => ({
      id,
      connected: list.filter((p) => p.state === "connected").length,
      total: list.length,
      places: list,
    }));
  const wanted = (p: Place) =>
    p.kind === "local"
      ? !around.busy.includes(p.id) && st.programs.some((r) => r.id === p.id && r.actions.includes("connect"))
      : p.kind === "wsl" && ["not_connected", "step", "failed"].includes(p.state);
  const connect_all = families.flatMap((f) => f.places.filter(wanted).map((p) => p.id));
  return { families, connect_all, ...st };
}

const connected = (r: Row): Row => ({
  ...r,
  state: "never_called",
  problems: [],
  detail: null,
  conflict: null,
  actions: ["check", "disconnect"],
  way: r.way ?? (r.id === "cursor" ? "address" : "command"),
});

/** What a press can do, as the service judges it (connections.connect_all). */
const DOES = ["connect", "fix", "update_plugin"] as const;

const result = (program: string, over: Partial<Result> = {}): Result => ({
  program,
  ok: true,
  changed: false,
  left: null,
  error: null,
  notes: [],
  code: null,
  command: null,
  ...over,
});

/** The place inside a distribution that an id names. */
function wslPlace(id: string) {
  const [program = "", name] = id.split("@wsl:");
  const distro = around.distros.find((d) => d.name === name);
  return distro && { program, distro };
}

function connectWsl(program: string, d: Distro, body: Connect): Result {
  const id = `${program}@wsl:${d.name}`;
  const conflict = d.conflicts?.[program];
  if (d.inside.includes(program)) d.known = [...new Set([...(d.known ?? []), program])];
  if (body.replace ? !conflict || body.shown !== conflict.hash : conflict) {
    const code = body.replace ? "changed" : "other_entry";
    const error = body.replace ? "the entry changed" : "another amemo entry is already here";
    refused[id] = error;
    return result(id, { ok: false, left: "decide", code, error });
  }
  if (around.fail.includes(id) || !d.inside.includes(program)) {
    const command = inWsl(program, d);
    const code = d.inside.includes(program) ? "refused" : "not_here";
    const error = code === "refused" ? "the command failed" : "program not found in the distribution";
    refused[id] = error;
    return result(id, { ok: false, left: "command", command, error, code });
  }
  delete refused[id];
  delete d.conflicts?.[program];
  const changed = Boolean(conflict) || !(d.waiting?.includes(program) || d.seen?.[program]);
  if (changed) delete d.seen?.[program];
  d.waiting = [...new Set([...(d.waiting ?? []), program])];
  return result(id, { left: "restart", changed });
}

function connectDistros(body: Connect, allowed: string[]): Result[] {
  const results: Result[] = [];
  for (const d of around.distros) {
    const todo = allowed.filter((p) => NAMES[p] && !d.seen?.[p] && !d.waiting?.includes(p));
    if (todo.length && body.family && !d.looked) {
      if (around.look) {
        results.push(result(`wsl:${d.name}`, { ok: false, code: around.look }));
        continue;
      }
      d.looked = true;
    }
    for (const p of todo) if (knownIn(d).includes(p)) results.push(connectWsl(p, d, body));
  }
  return results;
}

/** The pause of the service. False: the sample was reset meanwhile, the late press changes nothing. */
const wait = async (ms: number) => {
  const mine = around;
  await delay(ms);
  return mine === around;
};

const badRequest = () =>
  HttpResponse.json(
    { type: "about:blank", title: "bad_request", status: 400, code: "bad_request" },
    { status: 400, headers: { "content-type": "application/problem+json" } },
  );

/** «Приложения»: состояние в памяти мока; «Подключить всё» подключает найденные программы. */
export const handlersConnections = [
  http.get("/api/v1/connections", () => HttpResponse.json(answer())),
  http.post("/api/v1/connections/connect", async ({ request }) => {
    const body = (await request.json()) as Connect;
    const { program, replace, family } = body;
    const groups = FAMILIES.filter(([id]) => family === undefined || id === family);
    const allowed = groups.flatMap(([, ids]) => ids);
    if (family !== undefined && (program !== "all" || !allowed.length)) return badRequest();
    if (replace && (program === "all" || !body.shown?.startsWith("sha256:"))) return badRequest();
    if (!(await wait(120))) return HttpResponse.json({ ...answer(), results: [] });
    const there = wslPlace(program);
    if (there) {
      const done = connectWsl(there.program, there.distro, body);
      return HttpResponse.json({ ...answer(), results: [done] });
    }
    const results: Result[] = [];
    st = {
      ...st,
      programs: st.programs.map((r) => {
        const eligible = allowed.includes(r.id) && r.installed && r.kind === "agent";
        const repair = !family || r.state === "not_connected" || r.state === "broken";
        const wanted = eligible && repair && DOES.some((a) => r.actions.includes(a));
        if (program === "all" ? !wanted : r.id !== program) return r;
        if (r.conflict && !replace) {
          results.push(result(r.id, { ok: false, left: "decide", error: "two entries" }));
          return r;
        }
        if (around.fail.includes(r.id)) {
          const error = "PermissionError: access is denied";
          refused[r.id] = error;
          results.push(result(r.id, { ok: false, error, code: "no_write" }));
          return r;
        }
        delete refused[r.id];
        results.push(result(r.id, { changed: true, left: r.id === "claude-desktop" ? "restart" : null }));
        return connected(r);
      }),
    };
    if (program === "all") results.push(...connectDistros(body, allowed));
    return HttpResponse.json({ ...answer(), results });
  }),
  // «Отключить»: the row goes back to «не подключена»; the service removes only what amemo wrote
  http.post("/api/v1/connections/disconnect", async ({ request }) => {
    const { program } = (await request.json()) as { program: string };
    if (!(await wait(120))) return HttpResponse.json({ ...answer(), results: [] });
    const there = wslPlace(program);
    if (there) {
      const { distro, program: id } = there;
      const other = distro.conflicts?.[id];
      const changed = Boolean(distro.seen?.[id] || distro.waiting?.includes(id));
      delete distro.seen?.[id];
      delete refused[program];
      distro.waiting = (distro.waiting ?? []).filter((p) => p !== id);
      distro.known = [...new Set([...(distro.known ?? []), id])];
      if (other || around.fail.includes(program)) {
        const command = id === "codex" ? "codex mcp remove amemo" : "claude mcp remove --scope user amemo";
        const done = result(program, {
          ok: false,
          left: "command",
          command,
          code: other ? "other_entry" : "refused",
          error: other ? "the amemo entry has another command" : "the command failed",
        });
        return HttpResponse.json({ ...answer(), results: [done] });
      }
      return HttpResponse.json({ ...answer(), results: [result(program, { changed })] });
    }
    const known = st.programs.find((r) => r.id === program)?.actions.includes("disconnect");
    st = {
      ...st,
      programs: st.programs.map((r) =>
        r.id === program && known
          ? {
              ...r,
              state: "not_connected",
              way: null,
              last_seen: null,
              plugin_version: null,
              actions: ["connect"],
            }
          : r,
      ),
    };
    const done = known
      ? result(program, { changed: true })
      : result(program, { ok: false, error: "not connected by amemo", code: "not_here" });
    return HttpResponse.json({ ...answer(), results: [done] });
  }),
  // «Проверить» of a distribution
  http.post("/api/v1/connections/look", async ({ request }) => {
    const { place: asked } = (await request.json()) as { place: string };
    await delay(300);
    const distro = around.distros.find((d) => `wsl:${d.name}` === asked);
    if (!distro) return badRequest();
    const reason = around.look;
    if (!reason) distro.looked = true;
    const found = reason ? [] : distro.inside.map((p) => `${p}@${asked}`);
    return HttpResponse.json({ ...answer(), place: asked, found, reason, detail: null });
  }),
  http.post("/api/v1/connections/check", async ({ request }) => {
    const { program } = (await request.json()) as { program: string };
    const ok = st.programs.find((r) => r.id === program)?.state === "connected";
    return HttpResponse.json({ program, ok, reason: ok ? "ok" : "service_down", detail: null });
  }),
  http.post("/api/v1/connections/wizard", () => {
    st = { ...st, wizard_due: false };
    if (db.show) {
      db.show.wizard = false;
      db.save();
    }
    return HttpResponse.json({ wizard_due: false });
  }),
];
