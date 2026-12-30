// A batch of edits alone names no crystal: the service writes each into the crystal of its record, and refuses a batch
// that names another one. The place chosen for new thoughts decides only for what is new.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { rememberTarget } from "../crystals/choice";
import type { Proposal } from "./proposal";
import { flushAll, resetQueue } from "./submitQueue";
import { useSubmit } from "./useSubmit";

const LAB = "0193b7c2-0000-7000-8000-0000000000e1";
const NOTE = "0193b7c2-5e1a-7d40-9f2e-00000000001e";

afterEach(() => {
  rememberTarget(null);
  resetQueue();
});

function Send({ proposals, crystal }: { proposals: Proposal[]; crystal?: string }) {
  const submit = useSubmit();
  const send = () =>
    submit({ proposals, crystal }, { label: "Мачта", what: "заметка", kind: "note", about: [] });
  return (
    <button type="button" onClick={send}>
      Записать
    </button>
  );
}

const payload = { kind: "note", basis: "author", label: { ru: "Мачта" } };
const made: Proposal = { target: "atom", payload, record_id: null };
const edit: Proposal = { target: "atom", payload, record_id: NOTE, base_revision: 1 };

test.each<[string, Proposal[], string | undefined, string | undefined]>([
  ["an edit", [edit], undefined, undefined],
  ["a return to an older version", [{ ...edit, restore_revision: 1 }], undefined, undefined],
  ["a new record", [made], undefined, LAB],
  ["an edit beside a new record", [edit, made], undefined, LAB],
  ["an edit whose batch names a crystal", [edit], NOTE, NOTE],
])("the crystal of %s", async (_name, proposals, crystal, expected) => {
  db.crystals.push({ id: LAB, name: "Лаборатория", main: false, created_at: "2026-12-14T09:00:00Z" });
  rememberTarget(LAB);
  const sent: { crystal?: string }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as { crystal?: string });
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [],
        queued: [],
        report: {},
      });
    }),
  );
  await renderWithApp(<Send proposals={proposals} crystal={crystal} />);
  await userEvent.click(screen.getByRole("button", { name: "Записать" }));
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.crystal).toBe(expected);
});
