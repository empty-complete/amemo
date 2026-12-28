// A shared text left on this computer is read as any typed one, with what was typed beside it.
import { renderHook } from "@testing-library/react";
import type { Kept } from "../live/kept";
import type { Together } from "../live/Together";
import { draftKey, loadDraft, saveDraft } from "../write/drafts";
import { fromPayload } from "../write/proposal";
import { touch } from "../write/session";
import { useKept } from "./useKept";

afterEach(() => window.localStorage.clear());

test("what was typed beside «Вместе» stays with the text, over the revision it all began from", () => {
  const key = draftKey("edit", "atm:0193b7c2-5e1a-7d40-9f2e-0000000000b1");
  const of = { by: "", crystal: "c", base: { id: "rev5", n: 5 } };
  const bib = { type: "report", title: "Мачта" };
  const payload = { kind: "document", label: { ru: "Мачта" }, basis: "author", bib };
  const card = { bib: { ...bib, publisher: "Наука" }, en: {} };
  const asked = [{ key: draftKey("new", "quote:a1"), label: "Трос М-2", at: "values.about" }];
  const beside = { ...fromPayload(payload, undefined, "atom"), revision: 5, card, asked };
  saveDraft(key, { ...beside, session: touch(undefined, of, "shared") });
  const unsaved: Kept = {
    ref: "r",
    room: "R",
    key: "K",
    state: "",
    base: { id: "rev6", n: 6 },
    payload: { ...payload, body: { ru: "общий" } },
    slot: "ru",
  };
  const together = { unsaved, failed: null, shared: null, drop: vi.fn() } as unknown as Together;
  renderHook(() =>
    useKept({
      together,
      key,
      target: "atom",
      formOf: () => undefined,
      editing: false,
      mark: null,
      typist: (base) => ({ ...of, base }),
      reopen: vi.fn(),
    }),
  );
  const session = { state: "held", room: { id: "R" }, base: { id: "rev5", n: 5 } };
  expect(loadDraft(key)).toMatchObject({ body: "общий", card, asked, revision: 5, session });
});
