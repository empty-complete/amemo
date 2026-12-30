// The record N1 in a service that keeps what it takes, and writes one key once as the real one does: for the tests of
// what is typed over a stored record (features/write/land.ts).
import { HttpResponse, http } from "msw";
import { onTestFinished } from "vitest";
import type { components } from "../api/schema";
import { ASIDE, EDIT, keysOf, loadDraft, onTexts } from "../features/write/drafts";
import views from "../mocks/fixtures/records-b.json";
import { problem } from "../mocks/handlers-b";
import { server } from "../mocks/node";

export const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
export const ID = N1.slice(4);
/** The record made of a value. */
export const VALUE = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000b1";
export const REASON = "Укажите единицу измерения";
export const revisionId = (n: number) => `0193b7c2-5e1a-7d40-9f2e-0000000f000${n}`;

export interface Service {
  /** The texts of the record; another person adds one here. */
  revisions: Record<string, unknown>[];
  /** What came, in order: whole, and its proposals. */
  packets: { client_key: string }[];
  sent: { base_revision?: number; record_id?: string | null; payload: Record<string, unknown> }[];
  /** The records made beside it, in all their revisions: the values of the thing. */
  beside: Service["sent"];
  /** What it answers. lost: it writes, and the answer does not come; unlinked: the same between the own service and
   * the server of a crystal; away: nothing gets to it; old: the window is out of date. */
  answers: "ok" | "refused" | "lost" | "unlinked" | "away" | "signin" | "old";
  /** The record is not read again before this. */
  slow: Promise<void> | null;
  /** How often it was read after a save. */
  read: number;
}

/** What a joining is asked with. */
type Asked = { payload: Record<string, unknown>; choices?: { text?: string }[] };

/** more: what else its page says; first: the revisions it has at the start. */
export function typedService(
  more: object = {},
  first: Record<string, unknown>[] = [views[N1].payload],
): Service {
  const revisions = [...first];
  const seen: Service = { revisions, packets: [], sent: [], beside: [], answers: "ok", slow: null, read: 0 };
  const written = new Map<string, number>();
  const at = (n: number) => ({
    ...views[N1],
    ...more,
    revision: n,
    revision_id: revisionId(n),
    version_count: revisions.length,
    payload: revisions[n - 1],
  });
  server.use(
    http.get("/api/v1/records/:ref", async ({ request }) => {
      if (seen.sent.length) seen.read += 1;
      if (seen.sent.length && seen.slow) await seen.slow;
      const asked = Number(new URL(request.url).searchParams.get("revision"));
      return HttpResponse.json(at(asked || revisions.length));
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      const packet = (await request.json()) as { client_key: string; proposals: Service["sent"] };
      const { client_key, proposals } = packet;
      seen.packets.push(packet);
      seen.sent.push(...proposals);
      if (seen.answers === "away") return problem(503, "away");
      if (seen.answers === "signin") return problem(401, "sign in");
      if (seen.answers === "old") return problem(403, "out of date", "nothing was written", "session_old");
      if (seen.answers === "refused") {
        const issue = { code: "template", severity: "violation", message: REASON, ref: "@a", path: "" };
        return HttpResponse.json(
          { type: "about:blank", title: "refused", status: 422, code: "check_rejected", issues: [issue] },
          { status: 422, headers: { "Content-Type": "application/problem+json" } },
        );
      }
      const texts = proposals.filter((x) => x.record_id === ID);
      const values = proposals.filter((x) => x.record_id !== ID);
      if (!written.has(client_key)) seen.beside.push(...values);
      const n = written.get(client_key) ?? revisions.push(...texts.map((x) => x.payload));
      written.set(client_key, n);
      if (seen.answers === "lost") return problem(504, "late");
      if (seen.answers === "unlinked") return problem(409, "x", "no connection", "needs_connection");
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [
          ...texts.map(() => ({ ref: N1, record_id: ID, revision_id: revisionId(n), review_state: "none" })),
          ...values.map((x) => ({ ref: VALUE, record_id: VALUE.slice(4), created: !x.record_id })),
        ],
        queued: [],
        report: {},
      });
    }),
  );
  return seen;
}

/** What another wrote as the second revision is joined with the typed text, and no place is disputed, but for the one
 * given: it waits for a text of one's own. As the service does it, what stands in <private>…</private> is taken out
 * without a word. */
export function noDispute(but?: components["schemas"]["VersionPlace"], kind?: string) {
  server.use(
    http.post("/api/v1/records/:ref/versions/draft/preview", async ({ request }) => {
      const asked = JSON.stringify(await request.json()).replace(/<private>.*?<\/private>/g, "");
      const { payload, choices } = JSON.parse(asked) as Asked;
      const own = choices?.[0]?.text;
      const places = but && !own ? [but] : [];
      const joined = { ...payload, ...(own && { body: { ru: own } }), ...(kind && { kind }) };
      return HttpResponse.json({
        base: null,
        digest: "sha256:draft",
        heads: { mine: revisionId(1), other: revisionId(2) },
        joined: 1,
        places,
        result: { payload: joined, changes: [], digest: "sha256:joined", open: places.length },
        status: "draft",
        exposes: { chats: [], catalyst: false },
      });
    }),
  );
}

/** The answer: how often a title typed over a record was neither in this browser nor in the record, from now on. */
export function watchWords(seen: Service, title: string): () => number {
  let lost = 0;
  const there = () =>
    [EDIT, ASIDE].some((place) => keysOf(place).some((key) => loadDraft(key)?.label.includes(title))) ||
    seen.revisions.some((x) => JSON.stringify(x.label)?.includes(title));
  // a deed is over before the next one can come between: not in the middle of it
  const look = () => {
    if (!there()) lost += 1;
  };
  onTestFinished(onTexts(() => queueMicrotask(look)));
  return () => lost + (there() ? 0 : 1);
}
