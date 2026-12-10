import { HttpResponse, http } from "msw";
import roles from "./fixtures/graph-roles.json";
import bridges from "./fixtures/graph-roles-bridges.json";
import rolesMap from "./fixtures/graph-roles-map.json";

// Fixtures are computed by the real amemo.graph_roles: web/tools/make-roles-fixtures.py.
const SCOPES = ["all", "mine", "agents", "keeper", "ai"] as const;
type Scope = "all" | "mine" | "ai"; // the fixtures: agents and keeper read the «ai» snapshot

const problem = (status: number, code: string, detail: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

const scopeOf = (url: URL): Scope | null => {
  const raw = url.searchParams.get("scope") || "all";
  if (!(SCOPES as readonly string[]).includes(raw)) return null;
  return raw === "agents" || raw === "keeper" ? "ai" : (raw as Scope);
};

/** Roles of the graph: the «roles» project map, the compact summary and witnesses of one selected bridge. */
export const handlersRoles = [
  http.get("/api/v1/graph", ({ request }) => {
    const url = new URL(request.url);
    // any other map falls through to the next handler (handlers-c)
    if (url.searchParams.get("project") !== "roles" || url.searchParams.get("ref")) return undefined;
    return HttpResponse.json(rolesMap);
  }),
  http.get("/api/v1/graph/roles", ({ request }) => {
    const scope = scopeOf(new URL(request.url));
    if (!scope) return problem(400, "bad_request", "scope: allowed are all, mine, agents, keeper, ai");
    return HttpResponse.json(roles[scope]);
  }),
  http.get("/api/v1/graph/roles/bridge", ({ request }) => {
    const url = new URL(request.url);
    const scope = scopeOf(url);
    const ref = url.searchParams.get("ref");
    if (!scope || !ref) return problem(400, "bad_request", "ref and a valid scope are required");
    const snapshot = url.searchParams.get("snapshot");
    if (snapshot && snapshot !== roles[scope].snapshot)
      return problem(409, "snapshot_stale", "the graph changed: read /graph/roles again");
    const found = (bridges as Record<string, unknown>)[`${scope} ${ref}`];
    return found ? HttpResponse.json(found) : problem(404, "not_found", `${ref} is not a bridge in ${scope}`);
  }),
];
