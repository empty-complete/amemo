import { HttpResponse, http } from "msw";
import { expect, it } from "vitest";
import { server } from "../../mocks/node";
import {
  bindNewThread,
  draft,
  draftKey,
  type Entry,
  freezeContext,
  ownerKey,
  renderedRange,
  renewed,
  type Source,
  selectionRange,
  showContext,
  writeDraft,
} from "./context";
import { mentionAt } from "./mentions";

it("keeps the first version and the Unicode offsets of the second equal phrase", () => {
  const text = "😀 same same";
  const range = selectionRange(text, text.lastIndexOf("same"), text.length);
  expect(range).toEqual({ start: 7, end: 11, quote: "same" });
  const source: Source = { atom: "a", crystal: "c", number: 3, field: "body", language: "en", ...range! };
  const owner = ownerKey("vault", "owner"),
    key = draftKey(owner, "t");
  showContext(owner, [{ kind: "source", source }]);
  writeDraft(owner, key, "C");
  source.number = 4;
  showContext(owner, []);
  expect(draft(key).entries).toEqual([{ kind: "source", source: { ...source, number: 3 } }]);
  expect(draft(draftKey(ownerKey("other", "owner"), "t")).entries).toBeNull();
  expect(freezeContext([source])[0]).not.toBe(source);
});

it("resolves repeated plain text by DOM position and rejects ambiguous markdown", () => {
  const root = document.createElement("div");
  root.textContent = "😀 same same";
  document.body.append(root);
  const r = document.createRange();
  r.setStart(root.firstChild!, 8);
  r.setEnd(root.firstChild!, 12);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  expect(renderedRange(root, "😀 same same", sel)).toEqual({ quote: "same", start: 7, end: 11 });
  expect(renderedRange(root, "😀 **same** same", sel)).toBeNull();
  sel.removeAllRanges();
  root.remove();
});
it("treats email and closed formulas as text", () => {
  expect(mentionAt("ann@example.com")).toBeNull();
  expect(mentionAt("$x$ = 2")).toBeNull();
  expect(mentionAt("Compare [[Time")).toMatchObject({ kind: "atom", q: "Time" });
});

it("moves an unsent follow-up into the assigned thread and leaves a new draft empty", () => {
  const owner = ownerKey("typing", "owner");
  const guest = draftKey(owner, null);
  writeDraft(owner, guest, "My next question");
  bindNewThread(owner, "assigned");
  expect(draft(guest).text).toBe("");
  expect(draft(draftKey(owner, "assigned")).text).toBe("My next question");
});

it("reads whole records again before they are sent and leaves a chosen part as it was", async () => {
  const [whole, other, crystal] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const place = { crystal, number: 1, language: "en", start: 0, end: 3, quote: "Old" } as const;
  const chosen: Entry = { kind: "source", source: { ...place, atom: other, field: "body" } };
  const entries: Entry[] = [
    { kind: "source", wholeAtom: true, title: "Dew", source: { ...place, atom: whole, field: "body" } },
    chosen,
    { kind: "graph", edges: [] },
  ];
  const now = { ...place, atom: whole, number: 2, quote: "New" };
  const edges = [{ src: `atm:${whole}`, dst: `atm:${other}`, rel: "supports" }];
  const read = http.post("*/api/v1/catalyst/dialogue/context", async ({ request }) => {
    expect(await request.json()).toEqual({ atoms: [whole, other], language: "en" });
    const sources = [
      { ...now, field: "body" },
      { ...now, field: "description" },
      { ...now, atom: other, field: "body" },
    ];
    return HttpResponse.json({ sources, edges, nodes: [] });
  });
  server.use(read);
  expect(await renewed(entries, "en")).toEqual([
    { kind: "source", wholeAtom: true, title: "Dew", source: { ...now, field: "body" } },
    { kind: "source", wholeAtom: true, title: "Dew", source: { ...now, field: "description" } },
    chosen,
    { kind: "graph", edges },
  ]);
  // the service cannot read them now: everything stays, and it says so when they are sent
  server.use(http.post("*/api/v1/catalyst/dialogue/context", () => HttpResponse.error()));
  expect(await renewed(entries, "en")).toEqual(entries);
});
