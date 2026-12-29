// Actions outside this personal base (another server, a native dialog or a job it does not have)
// must stop at the mock worker too. Each route keeps the refusal its page can explain.
import { HttpResponse, http } from "msw";
import { cloudMock } from "./access";
import { db } from "./db";
import { problem } from "./documents";
import { peopleMock } from "./people";

const refuse = (status: number, code: string) => () => (db.show ? problem(status, code) : undefined);
const offline = refuse(503, "needs_connection");
const closed = refuse(409, "task_closed");
const dialog = refuse(403, "ticket_required");

export const handlersSampleRoutes = [
  http.post("/api/v1/cloud-access/check", () => {
    if (db.show) return HttpResponse.json(cloudMock.now());
  }),
  http.post("/api/v1/people/clear", () => {
    if (!db.show) return;
    const cleared = peopleMock.strangers.length;
    peopleMock.strangers = [];
    return HttpResponse.json({ cleared });
  }),
  http.delete("/api/v1/people/me/before", () => {
    if (db.show) return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/duplicates/clear/merge", async ({ request }) => {
    if (!db.show) return;
    const { items } = (await request.json()) as { items: unknown[] };
    return items.length ? problem(409, "clear_changed") : HttpResponse.json({ merged: [], skipped: [] });
  }),
  http.post("/api/v1/search/far", async ({ request }) => {
    if (!db.show) return;
    const { q } = (await request.json()) as { q: string };
    return HttpResponse.json({ q, groups: [] });
  }),
  http.post("/api/v1/objects/:id/taken", () => {
    if (db.show) return HttpResponse.json({ removed: 0 });
  }),
  http.post("/api/v1/documents/retractions/check", () => {
    if (!db.show) return;
    const fetched = new Date().toISOString();
    const result = { checked: 0, retracted: [], written: 0, proposals: 0, source: "local", fetched };
    return HttpResponse.json(result);
  }),

  http.post("/api/v1/remotes/pair", offline),
  http.post("/api/v1/remotes/key", offline),
  http.post("/api/v1/remotes/finish", offline),
  http.post("/api/v1/crystals/:id/remote/key", offline),
  http.post("/api/v1/crystals/:id/ontology/preview", offline),
  http.post("/api/v1/crystals/:id/ontology/apply", offline),
  http.put("/api/v1/crystals/:id/about/owner", offline),
  http.post("/api/v1/crystals/:id/about/owner", offline),
  http.post("/api/v1/about/look", offline),
  http.post("/api/v1/crystals/:id/moved", offline),
  http.post("/api/v1/crystals/:id/about/moved", offline),
  http.post("/api/v1/crystals/:id/neighbours", offline),
  http.delete("/api/v1/crystals/:id/neighbours/:nid", offline),
  http.post("/api/v1/crystals/:id/neighbours/:nid/look", offline),
  http.post("/api/v1/crystals/:id/far/records/:wire/own", offline),
  http.post("/api/v1/asks", offline),
  http.post("/api/v1/asks/:aid/connect", offline),
  http.delete("/api/v1/asks/:aid", closed),
  http.post("/api/v1/team/asks/:aid", closed),
  http.post("/api/v1/crystals/:id/team/asks/:aid", closed),
  http.put("/api/v1/team/me", refuse(403, "team_remote")),
  http.post("/api/v1/team/ids/:uid", closed),
  http.post("/api/v1/crystals/:id/team/ids/:uid", closed),
  http.post("/api/v1/team/admit", offline),
  http.post("/api/v1/crystals/:id/team/admit", offline),
  http.delete("/api/v1/crystals/:id/team/people/:card", offline),
  http.put("/api/v1/crystals/:id/team/people/:card", offline),
  http.post("/api/v1/records/:ref/versions/draft/preview", refuse(409, "version_moved")),
  http.post("/api/v1/records/:ref/versions/one", refuse(409, "version_moved")),
  http.put("/api/v1/records/:ref/kind", refuse(403, "forbidden")),
  http.post("/api/v1/records/:ref/kind/pin", refuse(403, "forbidden")),
  http.post("/api/v1/records/:ref/kind/unpin", refuse(403, "forbidden")),
  http.post("/api/v1/enrichment/proposals/:id/accept", closed),
  http.post("/api/v1/enrichment/proposals/:id/reject", closed),

  http.get("/api/v1/catalyst/reports/:id", closed),
  http.delete("/api/v1/catalyst/reports/:id", closed),
  http.post("/api/v1/catalyst/reports/:id/declined", closed),
  http.post("/api/v1/catalyst/jobs/:id/actions", closed),
  http.post("/api/v1/catalyst/revision/preview", refuse(503, "executor_unsupported")),
  http.post("/api/v1/chat/conversations/:slot/turns/:turn_id/apply", closed),
  http.post("/api/v1/catalyst/research/offers", offline),
  http.post("/api/v1/catalyst/research/decisions", closed),
  http.post("/api/v1/catalyst/dialogue/:job/proposal", closed),
  http.post("/api/v1/catalyst/dialogue/:job/confirm", closed),
  http.post("/api/v1/catalyst/dialogue/:job/again", refuse(503, "executor_unsupported")),

  http.get("/api/v1/references/list/:id", closed),
  http.post("/api/v1/documents/:id/versions", dialog),
  http.post("/api/v1/documents/:id/preference", refuse(409, "file_missing")),
  http.post("/api/v1/documents/:id/open", refuse(409, "file_missing")),
  http.post("/api/v1/documents/:id/reveal", refuse(409, "edition_not_in_documents")),
  http.post("/api/v1/zotero/read-file", refuse(409, "zotero_closed")),
  http.post("/api/v1/documents/jobs/:id/undo", closed),
  http.post("/api/v1/objects/:id/versions/:n/view", offline),
  http.delete("/api/v1/crystals/:id/files/:digest", offline),
  http.post("/api/v1/references/import/:id/files", dialog),
  http.post("/api/v1/objects/:id/versions/:n/place", dialog),
  http.post("/api/v1/documents/:id/files", dialog),
  http.post("/api/v1/highlights/:id/record", refuse(409, "highlight_no_file")),
  http.post("/api/v1/settings/documents/model", refuse(503, "download_failed")),
  http.post("/api/v1/documents/:id/parts", refuse(409, "file_missing")),
  http.post("/api/v1/run", refuse(403, "local_only")),
];
