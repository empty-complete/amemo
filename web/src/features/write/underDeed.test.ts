// A text typed over a record and not sent, while a deed over a version puts another text there: it lies where it lay,
// nothing sends it by itself, and the deed taken back leaves everything as before.
import { QueryClient } from "@tanstack/react-query";
import { q } from "../../api/queries";
import views from "../../mocks/fixtures/records-b.json";
import me from "../../mocks/fixtures/session.json";
import { N1, revisionId, typedService } from "../../test/typedService";
import { draftKey, loadDraft, saveDraft } from "./drafts";
import { endText } from "./land";
import { fromPayload } from "./proposal";
import { type SessionState, touch } from "./session";
import { underDeed } from "./underDeed";

const KEY = draftKey("edit", N1);
const TYPED = "Крепление мачты";
const FIRST = views[N1].payload;
const TAKEN = { ...FIRST, label: { ru: "Текст из другого кристалла" } };

function begin(state: SessionState) {
  const seen = typedService();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(q.session().queryKey, me as never);
  const silent = state === "ended" ? { silent: { times: 1, at: 0 } } : {};
  const session = touch(undefined, { by: "", crystal: null, base: { id: revisionId(1), n: 1 } }, state);
  saveDraft(KEY, {
    ...fromPayload(FIRST, undefined, "atom"),
    revision: 1,
    label: TYPED,
    session: { ...session, ...silent },
  });
  return { seen, qc, was: loadDraft(KEY) };
}
afterEach(() => window.localStorage.clear());

test.each<[SessionState, SessionState]>([
  ["held", "held"],
  ["refused", "refused"],
  ["ended", "apart"],
  ["typing", "apart"],
])("a text that is %s waits as %s under a deed, and is as before after it", async (state, waits) => {
  const { seen, qc, was } = begin(state);
  seen.revisions.push(TAKEN);
  const back = underDeed(qc, N1);
  const session = { state: waits, replaced: true };
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, revision: 1, session });
  expect(await endText(qc, KEY, "leave")).toBe("kept");
  expect(seen.sent).toEqual([]);
  seen.revisions.push(FIRST);
  await back();
  const base = { id: revisionId(3), n: 3 };
  expect(loadDraft(KEY)).toEqual({ ...was, revision: 3, session: { ...was?.session, base } });
});

test("somebody else's text came back: the typed one still waits to be joined with that", async () => {
  const { seen, qc } = begin("held");
  seen.revisions.push(TAKEN);
  const back = underDeed(qc, N1);
  seen.revisions.push({ ...FIRST, label: { ru: "Чужая правка" } });
  await back();
  expect(loadDraft(KEY)).toMatchObject({ label: TYPED, revision: 1, session: { state: "held" } });
  expect(loadDraft(KEY)?.session?.replaced).toBeUndefined();
});
