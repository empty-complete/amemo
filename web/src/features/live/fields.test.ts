// The fields of a shared text: what a save sends into the room, what is a clash, what only a plain edit can carry.
import { describe, expect, it } from "vitest";
import { canSet, fieldPlan, inRoom, same, slotText, withoutSlot } from "./fields";

describe("fieldPlan (read-3 together-send-2)", () => {
  const start = { kind: "note", ref: "x", label: { ru: "Старое" }, tags: ["a"] };

  it("sends what this person changed; an edit without ref changes nothing; both changed: a clash", () => {
    expect(fieldPlan({ kind: "note", label: { ru: "Новое" }, tags: ["a"] }, start, start)).toEqual({
      set: { label: { ru: "Новое" } },
      clash: [],
      mine: {},
      plain: [],
    });
    const room = { ...start, label: { ru: "Аннино" } };
    expect(fieldPlan({ kind: "note", label: { ru: "Старое" }, tags: ["a"] }, start, room)).toEqual({
      set: {},
      clash: [],
      mine: {},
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
    expect(fieldPlan(typed, was, was)).toEqual({ set: {}, clash: [], mine: {}, plain: [] });
    const room = { ...was, tags: ["a", "b"] };
    expect(fieldPlan({ ...typed, tags: ["a", "new"] }, was, room)).toEqual({
      set: { tags: ["a", "b", "new"] },
      clash: [],
      mine: {},
      plain: [],
    });
  });

  it("two values of one property are in dispute, the other properties go in (read-24 editor-3)", () => {
    const status = (value_text: string) => ({ property: "status", value_text });
    const colour = { property: "colour", value_text: "синий" };
    const height = { property: "height", value_text: "12 м" };
    const was = { qualifiers: [status("новая")] };
    const room = { qualifiers: [status("готово"), height] };
    expect(fieldPlan({ qualifiers: [status("в работе"), colour] }, was, room)).toEqual({
      set: { qualifiers: [status("готово"), height, colour] },
      clash: ["qualifiers"],
      mine: { qualifiers: [status("в работе"), height, colour] },
      plain: [],
    });
    expect(fieldPlan({ qualifiers: [] }, was, room).clash).toEqual(["qualifiers"]); // taken away here
    const two = { qualifiers: [status("новая"), status("срочная")] };
    const changed = { qualifiers: [status("новая"), status("в работе")] };
    expect(fieldPlan(changed, two, two)).toMatchObject({ set: changed, clash: [] });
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
