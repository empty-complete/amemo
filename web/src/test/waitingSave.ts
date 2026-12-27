// My save of a record that still waits for its time to undo, and the service that takes it or refuses it: for the tests
// of what the app writes past the queue. The test file empties the queue after each test (resetQueue).
import { HttpResponse, http } from "msw";
import { enqueue } from "../features/write/submitQueue";
import { server } from "../mocks/node";

/** The proposals the service was sent, in order. */
export type Sent = { base_revision?: number; restore_revision?: number }[];

export function waitingSave(ref: string, refuse = false): Sent {
  const sent: Sent = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      const { proposals } = (await request.json()) as { proposals: Sent };
      sent.push(...proposals);
      if (refuse)
        return HttpResponse.json(
          { type: "about:blank", title: "refused", status: 422, code: "check_rejected", issues: [] },
          { status: 422, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [{ ref, record_id: ref.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  const payload = { kind: "note", label: { ru: "Моя правка" }, body: { ru: "Текст правки." } };
  enqueue({
    label: "Моя правка",
    what: "заметка",
    kind: "note",
    about: [],
    body: {
      proposals: [{ target: "atom", payload, record_id: ref.slice(4), base_revision: 3 }],
      links: [],
    },
  });
  return sent;
}
