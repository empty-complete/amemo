// What agents may do in each crystal of the mock base (amemo/rights.py): the choices follow the order of amemo_right.
// What stands by default: nothing is chosen, no server narrows, the notice of the update is not due.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db } from "./db";
import { problem } from "./documents";

type Rights = components["schemas"]["Rights"];
type Mode = components["schemas"]["CatalystPolicyMode"];
type Sort = Rights["crystals"][number]["sort"];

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
  due: false,
  puts: [] as components["schemas"]["RightsChange"][],
  answers: [] as string[],
};

export const rightsMock = {
  state,
  reset() {
    state.version = 0;
    for (const map of [state.chosen, state.server, state.folders]) map.clear();
    state.due = false;
    state.puts = [];
    state.answers = [];
  },
};

const sortOf = (c: (typeof db.crystals)[number]): Sort => (c.remote ? "cloud" : "own");

function group(who: string, sort: Sort): Mode {
  const all = who === "catalyst" ? undefined : state.chosen.get(`* ${sort}`);
  return state.chosen.get(`${who} ${sort}`) ?? all ?? RULE[sort];
}

function view(who: string): Rights {
  const crystals = db.crystals
    .filter((c) => !c.retired)
    .map((c): Rights["crystals"][number] => {
      const sort = sortOf(c);
      const name =
        state.chosen.get(`${who} ${c.id}`) ??
        (who === "catalyst" ? undefined : state.chosen.get(`* ${c.id}`));
      const folder =
        name || who === "catalyst" || state.chosen.has(`${who} ${sort}`)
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

export const handlersRights = [
  http.get("/api/v1/rights", ({ request }) =>
    HttpResponse.json(view(new URL(request.url).searchParams.get("who") ?? "")),
  ),
  http.put("/api/v1/rights", async ({ request }) => {
    const change = (await request.json()) as components["schemas"]["RightsChange"];
    state.puts.push(change);
    const { who, mode, sort, crystal } = change;
    if (change.version !== state.version) return problem(409, "policy_changed");
    const c = db.crystals.find((x) => x.id === crystal);
    if (crystal && !c) return problem(404, "not_found");
    if (who === "catalyst" && mode === "service" && (c ? sortOf(c) : sort) === "cloud")
      return problem(422, "catalyst_reads_cloud");
    // a choice equal to what holds without it is not kept
    const key = `${who} ${crystal ?? sort}`;
    state.chosen.delete(key);
    const now = view(who);
    const without = c ? now.crystals.find((x) => x.id === c.id)?.mode : sort && now[sort].mode;
    if (mode && mode !== without) state.chosen.set(key, mode);
    state.version++;
    if (who !== "catalyst") state.due = false;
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
    return HttpResponse.json({ due: false });
  }),
];
