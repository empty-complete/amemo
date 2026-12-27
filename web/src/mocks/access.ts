// Access of apps (http_cloud of the service) on the sample: access keys are made, changed and deleted as the
// service does it. The key is in the answer of POST only; the list keeps its last 4 characters.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db, newId } from "./db";

type Grant = components["schemas"]["CloudGrant"];
type NewKey = { name?: string; write?: boolean; crystals?: string[]; outside?: boolean; replaces?: string };

const MAX_KEYS = 20;

const refused = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );

export const accessHandlers = [
  http.get("/api/v1/cloud-access/grants", () => HttpResponse.json(db.access)),
  http.post("/api/v1/cloud-access/keys", async ({ request }) => {
    const body = (await request.json()) as NewKey;
    const { grants, restored } = db.access;
    const old = restored.find((g) => g.kind === "key" && g.id === body.replaces);
    if (body.replaces && !old) return refused(404, "not_found");
    const name = (body.name ?? old?.client_name ?? "").trim();
    if (!name || name.length > 60) return refused(400, "bad_name");
    const crystals = body.crystals ?? old?.crystals ?? [];
    if (!crystals.length) return refused(400, "bad_crystals");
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
      write: body.write ?? old?.write ?? true,
      crystals,
      key_tail: key.slice(-4),
      outside,
      outdated: false,
      created_at: new Date().toISOString(),
      last_used_at: null,
    };
    db.access = { grants: [grant, ...grants], restored: restored.filter((g) => g !== old) };
    db.save();
    // the public address of the sample is closed
    const address = outside ? null : "http://127.0.0.1:8767/mcp";
    return HttpResponse.json({ grant, key, address }, { status: 201 });
  }),
  http.patch("/api/v1/cloud-access/grants/:id", async ({ params, request }) => {
    const grant = db.access.grants.find((g) => g.id === params.id);
    if (!grant) return refused(404, "not_found");
    Object.assign(grant, (await request.json()) as Pick<NewKey, "write" | "crystals">);
    db.save();
    return HttpResponse.json(grant);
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
