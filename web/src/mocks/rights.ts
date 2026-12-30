// What agents may do in each crystal of the mock base (amemo/rights.py): the choices follow the order of amemo_right;
// a site and a key have the rights they were given.
// What stands by default: nothing is chosen, no server narrows, the notice of the update is not due.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db } from "./db";
import { problem } from "./documents";

type Rights = components["schemas"]["Rights"];
type Mode = components["schemas"]["CatalystPolicyMode"];
type Sort = Rights["crystals"][number]["sort"];
type Agent = components["schemas"]["RightsAgent"];
/** What a site or a key was given: a right in every crystal by name, none for one that is not here. */
export type Given = { own: Mode; cloud: Mode; crystals: Record<string, Mode> };

const RULE: Record<Sort, Mode> = { own: "service", cloud: "read" };
const WIDTH: Record<Mode, number> = { deny: 0, read: 1, service: 2 };

const state = {
  version: 0,
  /** «<who> own», «<who> cloud» and «<who> <crystal>». */
  chosen: new Map<string, Mode>(),
  /** The limit of the server of a crystal. */
  server: new Map<string, Mode>(),
  /** The trusted project folder of a crystal. */
  folders: new Map<string, string>(),
  /** «grant:<id>» of the sites and keys; one put into db.access by hand has what its lists say. */
  given: new Map<string, Given>(),
  /** The programs that use amemo here: they stand on the page of a crystal. */
  used: ["claude-code", "codex"],
  due: false,
  puts: [] as components["schemas"]["RightsChange"][],
  answers: [] as string[],
};

export const rightsMock = {
  state,
  save() {
    if (!db.show) return;
    db.show.rights = { version: state.version, given: [...state.given], chosen: [...state.chosen] };
    db.save();
  },
  reset() {
    state.version = 0;
    for (const map of [state.chosen, state.server, state.folders, state.given]) map.clear();
    state.used = ["claude-code", "codex"];
    state.due = false;
    state.puts = [];
    state.answers = [];
  },
  /** What a site or a new key gets if the person changes nothing. */
  proposal: () => view("grant:new"),
  givenTo,
};

const sortOf = (c: (typeof db.crystals)[number]): Sort => (c.remote ? "cloud" : "own");

const active = () => db.crystals.filter((c) => !c.retired);
const grantOf = (who: string, among = db.access.grants) => among.find((g) => who === `grant:${g.id}`);

const inside = (given: Given, crystal: string): Mode => given.crystals[crystal] ?? "deny";

function givenTo(who: string): Given | undefined {
  if (who === "grant:new")
    return { ...RULE, crystals: Object.fromEntries(active().map((c) => [c.id, RULE[sortOf(c)]])) };
  const grant = grantOf(who, [...db.access.grants, ...db.access.restored]);
  if (!grant) return undefined;
  const right: Mode = grant.write ? "service" : "read";
  const listed: Given = {
    own: right,
    cloud: "read",
    crystals: Object.fromEntries(grant.crystals.map((id) => [id, right])),
  };
  return state.given.get(who) ?? listed;
}

/** The choice for a site or a key; the lists of its access follow, as in the service. */
function give(who: string, change: components["schemas"]["RightsChange"]) {
  const now = givenTo(who);
  const grant = grantOf(who);
  if (!now || !grant) return false;
  const next: Given = { ...now, crystals: { ...now.crystals } };
  const { mode, crystal, sort } = change;
  if (sort) {
    next[sort] = mode ?? RULE[sort];
    const follows = active().filter((c) => sortOf(c) === sort && inside(now, c.id) === now[sort]);
    for (const c of follows) next.crystals[c.id] = next[sort];
  }
  for (const c of active()) if (c.id === crystal) next.crystals[c.id] = mode ?? now[sortOf(c)];
  state.given.set(who, next);
  const rights = Object.entries(next.crystals);
  grant.crystals = rights.filter(([, right]) => right !== "deny").map(([id]) => id);
  grant.write = rights.some(([, right]) => right === "service");
  return true;
}

function group(who: string, sort: Sort): Mode {
  const given = givenTo(who);
  if (given) return given[sort];
  const all = who === "catalyst" ? undefined : state.chosen.get(`* ${sort}`);
  return state.chosen.get(`${who} ${sort}`) ?? all ?? RULE[sort];
}

function view(who: string): Rights {
  const given = givenTo(who);
  const crystals = active().map((c): Rights["crystals"][number] => {
    const sort = sortOf(c);
    const its = given && inside(given, c.id);
    const byName =
      state.chosen.get(`${who} ${c.id}`) ?? (who === "catalyst" ? undefined : state.chosen.get(`* ${c.id}`));
    const name = given ? (its === given[sort] ? undefined : its) : byName;
    const folder =
      given || name || who === "catalyst" || state.chosen.has(`${who} ${sort}`)
        ? null
        : (state.folders.get(c.id) ?? null);
    const mode = name ?? (folder ? "service" : group(who, sort));
    const server = state.server.get(c.id) ?? "service";
    return {
      id: c.id,
      name: c.name,
      sort,
      mode,
      named: !!name,
      folder,
      server,
      effective: WIDTH[mode] > WIDTH[server] ? server : mode,
      memory: c.purpose === "catalyst",
    };
  });
  return {
    version: state.version,
    who,
    own: { mode: group(who, "own") },
    cloud: { mode: group(who, "cloud") },
    crystals,
  };
}

const PROGRAMS: Record<string, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  cursor: "Cursor",
  vscode: "VS Code",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  kimi: "Kimi Code",
};
const SITES: Record<string, string> = {
  "claude.ai": "Claude",
  "claude.com": "Claude",
  "chatgpt.com": "ChatGPT",
};

/** Every agent: Catalyst, these programs, the sites and keys, last — every other program. */
function agents(programs: string[]): Agent[] {
  const site = (host: string) => SITES[host] ?? host;
  return [
    { who: "catalyst", kind: "catalyst", name: null, since: null },
    ...programs.map((id) => ({ who: id, kind: "program" as const, name: PROGRAMS[id] ?? id, since: null })),
    ...db.access.grants.map((g) => ({
      who: `grant:${g.id}`,
      kind: g.redirect_host === null ? ("key" as const) : ("site" as const),
      name: g.redirect_host === null ? g.client_name : site(g.redirect_host),
      since: g.created_at,
    })),
    { who: "*", kind: "other", name: null, since: null },
  ];
}

export const handlersRights = [
  http.get("/api/v1/rights", ({ request }) => {
    const who = new URL(request.url).searchParams.get("who") ?? "";
    if (who.startsWith("grant:") && !grantOf(who)) return problem(404, "not_found");
    return HttpResponse.json(view(who));
  }),
  http.get("/api/v1/rights/agents", () => {
    const every = view("*").crystals.filter((c) => c.server !== "deny");
    return HttpResponse.json({
      version: state.version,
      total: every.length,
      own: every.filter((c) => c.sort === "own").length,
      agents: agents(Object.keys(PROGRAMS)).map((a) => {
        const { crystals } = view(a.who);
        return {
          ...a,
          seen: crystals.filter((c) => c.effective !== "deny").length,
          writes: crystals.filter((c) => c.effective === "service").length,
        };
      }),
    });
  }),
  http.get("/api/v1/rights/crystals/:id", ({ params }) => {
    const here = (who: string) => view(who).crystals.find((c) => c.id === params.id);
    const crystal = here("*");
    if (!crystal) return problem(404, "not_found");
    const own = (id: string) => [...state.chosen.keys()].some((key) => key.startsWith(`${id} `));
    const { id, name, sort, server } = crystal;
    return HttpResponse.json({
      version: state.version,
      crystal: { id, name, sort, server },
      agents: agents(Object.keys(PROGRAMS).filter((p) => state.used.includes(p) || own(p))).map((a) => {
        const right = here(a.who) ?? crystal;
        return { ...a, mode: right.mode, effective: right.effective };
      }),
    });
  }),
  http.put("/api/v1/rights", async ({ request }) => {
    const change = (await request.json()) as components["schemas"]["RightsChange"];
    state.puts.push(change);
    const { who, mode, sort, crystal } = change;
    if (change.version !== state.version) return problem(409, "policy_changed");
    const c = db.crystals.find((x) => x.id === crystal);
    if (crystal && !c) return problem(404, "not_found");
    if (who.startsWith("grant:")) {
      if (!give(who, change)) return problem(404, "not_found");
      state.version++;
      state.due = false;
      rightsMock.save();
      return HttpResponse.json(view(who));
    }
    // a choice equal to what holds without it is not kept
    const key = `${who} ${crystal ?? sort}`;
    state.chosen.delete(key);
    const now = view(who);
    const without = c ? now.crystals.find((x) => x.id === c.id)?.mode : sort && now[sort].mode;
    if (mode && mode !== without) state.chosen.set(key, mode);
    state.version++;
    if (who !== "catalyst") state.due = false;
    rightsMock.save();
    return HttpResponse.json(view(who));
  }),
  http.get("/api/v1/rights/notice", () => HttpResponse.json({ due: state.due })),
  http.post("/api/v1/rights/notice", async ({ request }) => {
    const { answer } = (await request.json()) as { answer: "ok" | "undo" };
    state.answers.push(answer);
    if (answer === "undo") {
      state.chosen.set("* cloud", "service");
      state.version++;
    }
    state.due = false;
    rightsMock.save();
    return HttpResponse.json({ due: false });
  }),
];
