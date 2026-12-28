// Access of apps (http_cloud of the service) on the sample: access keys are made and deleted as the service does it;
// their rights are changed by PUT /rights (mocks/rights.ts). The key is in the answer of POST only; the list keeps its
// last 4 characters.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db, newId } from "./db";
import { type Given, rightsMock } from "./rights";

type Grant = components["schemas"]["CloudGrant"];
type NewKey = Partial<Given> & { name?: string; outside?: boolean; replaces?: string };

const MAX_KEYS = 20;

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
  http.get("/api/v1/cloud-access/grants", () => HttpResponse.json(db.access)),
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
    db.save();
    // the public address of the sample is closed
    const address = outside ? null : "http://127.0.0.1:8767/mcp";
    return HttpResponse.json({ grant, key, address, texts: address && texts(address, key) }, { status: 201 });
  }),
  // amemo asks its own address with the new key; the key itself is not kept, only its last 4 characters
  http.post("/api/v1/cloud-access/keys/check", async ({ request }) => {
    const { key } = (await request.json()) as { key: string };
    const grant = db.access.grants.find((g) => g.kind === "key" && g.key_tail === key.slice(-4));
    if (!grant) return refused(404, "not_found");
    const reason = grant.outside ? "address_closed" : "ok";
    return HttpResponse.json({ ok: reason === "ok", reason, detail: null });
  }),
  http.delete("/api/v1/cloud-access/grants/:id", ({ params }) => {
    const { grants, restored } = db.access;
    const left = (list: Grant[]) => list.filter((g) => g.id !== params.id);
    if (left(grants).length + left(restored).length === grants.length + restored.length)
      return refused(404, "not_found");
    db.access = { grants: left(grants), restored: left(restored) };
    db.save();
    return new HttpResponse(null, { status: 204 });
  }),
];
