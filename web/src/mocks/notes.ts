// What Catalyst did at the words of a note and what he asks (contract: RecordView.catalyst and .marks,
// /records/{ref}/marks, /records/{ref}/person, /marks/{id}/answer) in the mocks. An answer closes its question.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db } from "./db";
import { problem } from "./documents";

type S = components["schemas"];
export type Noted = Pick<S["RecordView"], "catalyst" | "marks">;

const id = (n: number) => `0194b1d0-0000-7000-8000-${String(n).padStart(12, "0")}`;
/** The package of an answer. */
export const ANSWERED = id(1);

export const notesMock = {
  before: new Map<string, Noted>(),
  undo(): string[] {
    const restored = [...notesMock.before.keys()];
    for (const [ref, noted] of notesMock.before) notesMock.put(ref, noted);
    notesMock.before.clear();
    return restored;
  },
  /** What was sent: the address after /api/v1 and the body. */
  sent: [] as [path: string, body: unknown][],
  /** How many records one answer reaches. */
  reaches: 1,
  /** The question was answered in another window. */
  closed: false,
  /** What the page of a record shows from now on. */
  put(ref: string, noted: Noted) {
    db.views[ref] = { ...db.views[ref], ...noted } as never;
  },
  reset() {
    notesMock.before.clear();
    notesMock.sent = [];
    notesMock.reaches = 1;
    notesMock.closed = false;
  },
};

const at = (ref: string) => db.views[ref] as unknown as Noted | undefined;
const close = (mark: string) => {
  for (const ref of Object.keys(db.views))
    if (at(ref)?.marks) notesMock.put(ref, { marks: at(ref)?.marks?.filter((m) => m.id !== mark) });
};
const answered = () => HttpResponse.json({ changeset: ANSWERED, records: notesMock.reaches });

export const handlersNotes = [
  http.post("/api/v1/records/:ref/marks", ({ params }) => {
    const ref = String(params.ref);
    if (!at(ref)) return problem(404, "not_found");
    const others = (at(ref)?.marks ?? []).filter((m) => m.kind !== "again");
    notesMock.put(ref, { marks: [...others, { id: id(2), kind: "again", state: "open" }] });
    return HttpResponse.json({ id: id(2) }, { status: 201 });
  }),
  http.delete("/api/v1/records/:ref/marks/:id", ({ params }) => {
    close(String(params.id));
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/records/:ref/person", async ({ params, request }) => {
    notesMock.sent.push([`/records/${params.ref}/person`, await request.json()]);
    if (db.show) {
      const ref = String(params.ref);
      notesMock.before.clear();
      notesMock.before.set(ref, { catalyst: at(ref)?.catalyst });
    }
    notesMock.put(String(params.ref), { catalyst: undefined });
    return answered();
  }),
  http.post("/api/v1/marks/:id/answer", async ({ params, request }) => {
    notesMock.sent.push([`/marks/${params.id}/answer`, await request.json()]);
    if (db.show) {
      notesMock.before.clear();
      for (const ref of Object.keys(db.views)) {
        const marks = at(ref)?.marks;
        if (marks?.some((m) => m.id === params.id)) notesMock.before.set(ref, { marks });
      }
    }
    close(String(params.id));
    return notesMock.closed ? problem(409, "mark_closed") : answered();
  }),
];
