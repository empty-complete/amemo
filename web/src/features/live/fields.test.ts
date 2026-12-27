// The fields of a shared text: what a save sends into the room, what is a clash, what only a plain edit can carry.
import { describe, expect, it } from "vitest";
import { canSet, fieldPlan, inRoom, same, slotText, withoutSlot } from "./fields";

describe("fieldPlan (read-3 together-send-2)", () => {
  const start = { kind: "note", ref: "x", label: { ru: "Старое" }, tags: ["a"] };

  it("sends what this person changed; an edit without ref changes nothing; both changed: a clash", () => {
    expect(fieldPlan({ kind: "note", label: { ru: "Новое" }, tags: ["a"] }, start, start)).toEqual({
      set: { label: { ru: "Новое" } },
      clash: [],
      plain: [],
    });
    const room = { ...start, label: { ru: "Аннино" } };
    expect(fieldPlan({ kind: "note", label: { ru: "Старое" }, tags: ["a"] }, start, room)).toEqual({
      set: {},
      clash: [],
      plain: [],
    }); // unchanged here: the room's title stays
    expect(fieldPlan({ kind: "note", label: { ru: "Борино" }, tags: ["a"] }, start, room).clash).toEqual([
      "label",
    ]);
    expect(fieldPlan({ ...start, kind: "task" }, start, start).plain).toEqual(["kind"]);
  });

  it("compares by value: a source in another key order is no change; lists changed on both sides keep both (read-6 live-moved-0)", () => {
    const was = { ...start, sources: [{ quote: "q", object: "obj:1", role: "cites" }] };
    const typed = { ...was, sources: [{ role: "cites", selectors: [], object: "obj:1", quote: "q" }] };
    expect(fieldPlan(typed, was, was)).toEqual({ set: {}, clash: [], plain: [] });
    const room = { ...was, tags: ["a", "b"] };
    expect(fieldPlan({ ...typed, tags: ["a", "new"] }, was, room)).toEqual({
      set: { tags: ["a", "b", "new"] },
      clash: [],
      plain: [],
    });
  });
});

it("the live text is one language of the body; the others are a field", () => {
  const payload = { kind: "note", body: { ru: "строка", en: "line" } };
  expect(slotText(payload, "ru")).toBe("строка");
  expect(slotText(payload, "de")).toBe("");
  expect(slotText(null, "ru")).toBe("");
  expect(withoutSlot(payload, "ru")).toEqual({ kind: "note", body: { en: "line" } });
  expect(withoutSlot({ kind: "note", body: { ru: "строка" } }, "ru")).toEqual({ kind: "note" });
  expect(payload.body.ru).toBe("строка");
  expect(same({ a: 1, b: [] }, { b: null, a: 1 })).toBe(true);
});

it("which fields a press sets for the room, and which of the form live there (spec-28 live-2)", () => {
  const fields = ["label", "tags", "sources", "body", "bib", "kind", "confidence"];
  expect(fields.filter(canSet)).toEqual(["label", "tags", "sources", "body"]);
  expect(fields.filter(inRoom)).toEqual(["label", "tags", "sources", "bib"]);
});
