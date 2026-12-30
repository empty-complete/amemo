// Access of apps (http_cloud of the service) on the sample: the address on the internet, who signs in through it, the
// access keys. Their rights are changed by PUT /rights (mocks/rights.ts). The key is in the answer of POST only; the
// list keeps its last 4 characters.
import { HttpResponse, http } from "msw";
import type { components, operations } from "../api/schema";
import { db, newId } from "./db";
import { needsMock } from "./needs";
import { type Given, rightsMock } from "./rights";

type Grant = components["schemas"]["CloudGrant"];
type Access = components["schemas"]["CloudAccess"];
type SignIn = components["schemas"]["CloudSignIn"];
export type Decision = operations["decideCloudSignIn"]["requestBody"]["content"]["application/json"];
type NewKey = Partial<Given> & { name?: string; outside?: boolean; replaces?: string };

const MAX_KEYS = 20;
const HELPER = "https://amemo.tail0.ts.net";
const CLOSED: Access = {
  enabled: false,
  state: "off",
  address: null,
  connector_url: null,
  action_url: null,
  detail: null,
  grants: 0,
  window_until: null,
  one_button: true,
  own_address: false,
  cloud_port: 8768,
};
const at = (address: string) => ({ address, connector_url: `${address}/mcp` });

let access = { ...CLOSED };
let asks: SignIn[] = [];
const allowed = new Map<string, Given>();
/** What the helper says to a start; «on» — Tailscale knows this computer already. */
let start: Partial<Access> = { state: "on" };
const change = (over: Partial<Access>) => {
  access = { ...access, ...over };
};
const now = (): Access => ({
  ...access,
  grants: db.access.grants.filter((g) => g.kind === "sign_in" && !g.outdated).length,
});

/** The address of the sample. It is closed at first, as by default. */
export const cloudMock = {
  now,
  asks: () => asks,
  reset() {
    access = { ...CLOSED };
    asks = [];
    allowed.clear();
    start = { state: "on" };
  },
  set: change,
  /** It is open, and answers. */
  open: () => change({ enabled: true, state: "on", action_url: null, detail: null, ...at(HELPER) }),
  /** The next starts lead to this. */
  starts: (over: Partial<Access>) => {
    start = over;
  },
  /** The person went to connect a site: it is let in for ten minutes. */
  window: () => change({ window_until: new Date(Date.now() + 600_000).toISOString() }),
  /** An app has come to the sign-in page. Like the service, it lets nobody in while no site is waited for. */
  ask(over: Partial<SignIn> = {}): SignIn {
    const time = new Date();
    if (!access.enabled || !access.window_until || Date.parse(access.window_until) <= time.getTime())
      throw new Error("window_closed");
    const made: SignIn = {
      id: newId("task"),
      redirect_host: "claude.ai",
      client_name: "Claude",
      known: true,
      name_unverified: false,
      client_host: null,
      created_at: time.toISOString(),
      expires_at: new Date(time.getTime() + 600_000).toISOString(),
      age_seconds: 10,
      approved: false,
      ...over,
    };
    asks = [...asks, made];
    return made;
  },
  /** The person has answered; null — nobody here asked under this id. */
  decide(id: string, body: Decision) {
    if (!asks.some((r) => r.id === id)) return null;
    if (body.decision === "deny") {
      asks = asks.filter((r) => r.id !== id);
      return { id, decision: "denied" };
    }
    const { own = "service", cloud = "read", crystals = {} } = body;
    allowed.set(id, { own, cloud, crystals });
    // one answer lets one app in: the others are turned away, and nobody is waited for any more
    asks = asks.flatMap((r) => (r.id === id ? [{ ...r, approved: true }] : r.approved ? [r] : []));
    change({ window_until: null });
    return { id, decision: "approved", confirm: "K7M-2QX" };
  },
  /** The code was typed on that page: the app has its access. */
  typed(id: string) {
    const asked = asks.find((r) => r.id === id);
    const given = allowed.get(id);
    if (!asked || !given) return;
    asks = asks.filter((r) => r !== asked);
    const rights = Object.entries(given.crystals).filter(([, right]) => right !== "deny");
    const grant: Grant = {
      id: newId("task"),
      request_id: id,
      kind: "sign_in",
      client_name: asked.client_name,
      redirect_host: asked.redirect_host,
      known: asked.known,
      name_unverified: asked.name_unverified,
      agent: `model:cloud-${asked.redirect_host}-${id.slice(-4)}`,
      write: rights.some(([, right]) => right === "service"),
      crystals: rights.map(([crystal]) => crystal),
      key_tail: null,
      outside: true,
      outdated: false,
      created_at: new Date().toISOString(),
      last_used_at: null,
    };
    rightsMock.state.given.set(`grant:${grant.id}`, given);
    db.access = { ...db.access, grants: [grant, ...db.access.grants] };
    rightsMock.save();
  },
};

const refused = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** The ready settings of the answer, as http_cloud.key_texts of the service. */
function texts(url: string, key: string) {
  const Authorization = `Bearer ${key}`;
  const amemo = { type: "http", url, headers: { Authorization } };
  const add = "claude mcp add --transport http --scope user amemo";
  return {
    mcp_servers: JSON.stringify({ mcpServers: { amemo } }, null, 2),
    vscode: JSON.stringify({ servers: { amemo } }, null, 2),
    command: `${add} ${url} --header "Authorization: ${Authorization}"`,
  };
}

export const accessHandlers = [
  http.get("/api/v1/cloud-access", () => HttpResponse.json(now())),
  http.post("/api/v1/cloud-access/start", () => {
    if (access.own_address || access.one_button) {
      change({ enabled: true, action_url: null, detail: null, ...start });
      if (!access.own_address && access.state === "on") change(at(HELPER));
    }
    return HttpResponse.json(now());
  }),
  http.post("/api/v1/cloud-access/stop", () => {
    change({ enabled: false, state: "off", action_url: null, detail: null, window_until: null });
    return HttpResponse.json(now());
  }),
  http.post("/api/v1/cloud-access/window", () => {
    cloudMock.window();
    return HttpResponse.json(now());
  }),
  // an empty address closes the access: it does not stay open without one
  http.put("/api/v1/cloud-access/address", async ({ request }) => {
    const { address } = (await request.json()) as { address: string | null };
    if (address === null)
      change({ enabled: false, state: "off", address, connector_url: null, own_address: false });
    else change({ ...at(address), own_address: true });
    return HttpResponse.json(now());
  }),
  // GET /rights says nothing of an access that is switched off: what it was allowed comes with it
  http.get("/api/v1/cloud-access/grants", () => {
    const { grants, restored } = db.access;
    const had = restored.map((g) => ({ ...g, rights: rightsMock.givenTo(`grant:${g.id}`) }));
    return HttpResponse.json({ grants, restored: had });
  }),
  http.post("/api/v1/cloud-access/keys", async ({ request }) => {
    const body = (await request.json()) as NewKey;
    const { grants, restored } = db.access;
    const old = restored.find((g) => g.kind === "key" && g.id === body.replaces);
    if (body.replaces && !old) return refused(404, "not_found");
    const name = (body.name ?? old?.client_name ?? "").trim();
    if (!name || name.length > 60) return refused(400, "bad_name");
    // without crystals a key made in the place of an old one takes all its rights
    const kept = old && !body.crystals ? rightsMock.givenTo(`grant:${old.id}`) : undefined;
    const given: Given = {
      own: body.own ?? kept?.own ?? "service",
      cloud: body.cloud ?? kept?.cloud ?? "read",
      crystals: body.crystals ?? kept?.crystals ?? {},
    };
    const rights = Object.entries(given.crystals).filter(([, right]) => right !== "deny");
    if (!rights.length) return refused(400, "bad_crystals");
    if (grants.filter((g) => g.kind === "key").length >= MAX_KEYS) return refused(409, "too_many_keys");
    const outside = body.outside ?? old?.outside ?? false;
    const id = newId("task");
    const key = `amk_only-a-sample-not-a-key-${id.slice(-4)}`;
    const grant: Grant = {
      id,
      kind: "key",
      client_name: name,
      redirect_host: null,
      known: false,
      name_unverified: false,
      agent: `model:cloud-key-${id.slice(-4)}`,
      write: rights.some(([, right]) => right === "service"),
      crystals: rights.map(([crystal]) => crystal),
      key_tail: key.slice(-4),
      outside,
      outdated: false,
      created_at: new Date().toISOString(),
      last_used_at: null,
    };
    db.access = { grants: [grant, ...grants], restored: restored.filter((g) => g !== old) };
    rightsMock.state.given.set(`grant:${id}`, given);
    rightsMock.save();
    db.save();
    const address = outside ? access.enabled && access.connector_url : "http://127.0.0.1:8767/mcp";
    const ready = { address: address || null, texts: address ? texts(address, key) : null };
    return HttpResponse.json({ grant, key, ...ready }, { status: 201 });
  }),
  // amemo asks its own address with the new key; the key itself is not kept, only its last 4 characters
  http.post("/api/v1/cloud-access/keys/check", async ({ request }) => {
    const { key } = (await request.json()) as { key: string };
    const grant = db.access.grants.find((g) => g.kind === "key" && g.key_tail === key.slice(-4));
    if (!grant) return refused(404, "not_found");
    const reason = grant.outside && !access.enabled ? "address_closed" : "ok";
    return HttpResponse.json({ ok: reason === "ok", reason, detail: null });
  }),
  http.delete("/api/v1/cloud-access/grants/:id", ({ params }) => {
    const { grants, restored } = db.access;
    const left = (list: Grant[]) => list.filter((g) => g.id !== params.id);
    if (left(grants).length + left(restored).length === grants.length + restored.length)
      return refused(404, "not_found");
    if (db.show) {
      const request = grants.find((g) => g.id === params.id)?.request_id;
      const row = needsMock.rows.find(
        (r) => r.kind === "signin" && (r.values as { id: string }).id === request,
      );
      if (row) needsMock.gone.delete(row.key);
      db.show.gone = [...needsMock.gone];
      rightsMock.state.given.delete(`grant:${params.id}`);
      rightsMock.save();
    }
    db.access = { grants: left(grants), restored: left(restored) };
    db.save();
    return new HttpResponse(null, { status: 204 });
  }),
];
