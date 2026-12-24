import { expect, it } from "vitest";
import {
  bindNewThread,
  draft,
  draftKey,
  freezeContext,
  ownerKey,
  renderedRange,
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
  const source: Source = {
    atom: "a",
    crystal: "c",
    number: 3,
    field: "body",
    language: "en",
    ...range!,
  };
  const owner = ownerKey("vault", "owner"),
    key = draftKey(owner, "t");
  showContext(owner, [{ kind: "source", source }]);
  writeDraft(owner, key, "C");
  source.number = 4;
  showContext(owner, []);
  expect(draft(key).entries).toEqual([
    { kind: "source", source: { ...source, number: 3 } },
  ]);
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
  expect(renderedRange(root, "😀 same same", sel)).toEqual({
    quote: "same",
    start: 7,
    end: 11,
  });
  expect(renderedRange(root, "😀 **same** same", sel)).toBeNull();
  sel.removeAllRanges();
  root.remove();
});
it("treats email and closed formulas as text", () => {
  expect(mentionAt("ann@example.com")).toBeNull();
  expect(mentionAt("$x$ = 2")).toBeNull();
  expect(mentionAt("Compare [[Time")).toMatchObject({
    kind: "atom",
    q: "Time",
  });
});

it("moves an unsent follow-up into the assigned thread and leaves a new draft empty", () => {
  const owner = ownerKey("typing", "owner");
  const guest = draftKey(owner, null);
  writeDraft(owner, guest, "My next question");
  bindNewThread(owner, "assigned");
  expect(draft(guest).text).toBe("");
  expect(draft(draftKey(owner, "assigned")).text).toBe("My next question");
});
