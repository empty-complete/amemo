import { HttpResponse, http } from "msw";
import roles from "./fixtures/graph-roles.json";
import bridges from "./fixtures/graph-roles-bridges.json";
import rolesMap from "./fixtures/graph-roles-map.json";

// Fixtures are computed by the real amemo.graph_roles: web/tools/make-roles-fixtures.py.
const SCOPES = ["all", "library", "mine", "agents", "keeper", "others", "ai"];
type Scope = "all" | "mine" | "ai"; // the fixtures: agents and keeper read the «ai» one, other sets — «all»

const problem = (status: number, code: string, detail: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

const scopeOf = (url: URL): Scope | null => {
  const words = url.searchParams
    .getAll("scope")
    .flatMap((value) => value.split(","))
    .filter(Boolean);
  if (!words.every((word) => SCOPES.includes(word) || /^(person|model):./.test(word))) return null;
  if (!words.length) return "all";
  if (words.every((word) => word === "mine")) return "mine";
  return words.every((word) => ["agents", "keeper", "ai"].includes(word)) ? "ai" : "all";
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
    if (!scope) return problem(400, "bad_request", "scope: one of all, mine, agents, keeper, others, ai");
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
