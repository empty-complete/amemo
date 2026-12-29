// The form beside a shared text: what another set comes in where nothing was changed here, what is typed here goes to
// the others, a field is held only while its person is in it, and no value takes the place of another unseen.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import templates from "../../mocks/fixtures/templates.json";
import { SharedText } from "../live/collab";
import { type Draft, fromPayload, type Template, withKind } from "./proposal";
import { overlay, ownFields, storedKeys, useSharedFields, withField } from "./sharedFields";

type Body = Record<string, unknown>;
const T = (code: string) => (templates as Template[]).find((t) => t.code === code);
const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const NOTE = { kind: "note", label: { ru: "Мачта" }, about: [E3], tags: ["ветер"], basis: "author" };
const draft = (payload: Body, kind = "note") => fromPayload(payload, T(kind), "atom");

const open: SharedText[] = [];
afterEach(() => {
  cleanup();
  for (const text of open.splice(0)) text.leave();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("the form and the fields of the record", () => {
  it("a deviation shares its decision separately from the live text", () => {
    const stored = { ...NOTE, kind: "deviation", body: { ru: "Течь" }, description: { ru: "Закрыли" } };
    const typed = { ...draft(stored, "deviation"), decided: "Заменили" };
    expect(ownFields(typed, undefined, stored).description).toEqual({ ru: "Заменили" });
    const next = withField(typed, "description", { description: { ru: "Проверили" } }, undefined);
    expect(next).toMatchObject({ body: "Течь", decided: "Проверили" });
  });

  it("when the kind changes only the other language moves with the fields of the room", () => {
    const stored = {
      ...NOTE,
      kind: "deviation",
      body: { en: "Leak" },
      description: { ru: "Закрыли", en: "Closed" },
    };
    const note = withKind({ ...draft(stored), body: "Течь", decided: "Заменили" }, "note", stored, "ru");
    const fields = ownFields(note, T("note"), stored, undefined, "ru");
    expect(fields.body).toEqual({ en: "Leak\n\nClosed" });
    expect(fields).not.toHaveProperty("description");
  });

  it("a decision in the language of the live text is not lost when the screen shows another one", () => {
    // body.ru is the live text
    const room = { ...NOTE, kind: "deviation", description: { ru: "Закрыли", en: "Closed" } };
    const shown = fromPayload({ ...room, body: { ru: "Течь" } }, undefined, "atom", "en");
    expect(shown).toMatchObject({ body: "Течь", decided: "Closed" });
    const note = withKind({ ...shown, decided: "Replaced" }, "note", room, "ru");
    expect(note.body).toBe("Течь\n\nЗакрыли\n\nReplaced");
    expect(ownFields(note, T("note"), room, undefined, "ru")).toEqual(NOTE);
  });

  it("a kind changed there and back leaves the words of «Решили» once, in the texts", () => {
    const words = { ru: "Закрыли", en: "Closed" };
    const room = { ...NOTE, kind: "deviation", body: { en: "Leak" }, description: words };
    const note = withKind({ ...draft(room, "deviation"), body: "Течь" }, "note", room, "ru");
    const back = withKind(note, "deviation", ownFields(note, undefined, room, undefined, "ru"), "ru");
    expect(back).toMatchObject({ body: "Течь\n\nЗакрыли", decided: "" });
    const moved = { ...NOTE, kind: "deviation", body: { en: "Leak\n\nClosed" } };
    expect(ownFields(back, undefined, room, undefined, "ru")).toEqual(moved);
    const again = ownFields({ ...back, decided: "Сняли" }, undefined, room, undefined, "ru");
    expect(again).toEqual({ ...moved, description: { ru: "Сняли" } });
  });

  it("«Решили» typed over a note and taken back into its text stays in no field; words of another do", () => {
    const typed = { ...withKind(draft(NOTE), "deviation", NOTE, "ru"), body: "Течь", decided: "Закрыли" };
    const sent = { ...NOTE, description: { ru: "Закрыли" } };
    const note = withKind(typed, "note", sent, "ru");
    expect(note.body).toBe("Течь\n\nЗакрыли");
    expect(ownFields(note, T("note"), sent, undefined, "ru")).toEqual(NOTE);
    const theirs = { ...NOTE, description: { ru: "Закрыли", en: "Moved." } };
    const left = { ...NOTE, description: { en: "Moved." } };
    expect(ownFields(note, T("note"), theirs, undefined, "ru")).toEqual(left);
  });

  it("«Решили» typed over a note and erased leaves the room, and the kind taken back brings it to no text", () => {
    const typed = { ...withKind(draft(NOTE), "deviation", NOTE, "ru"), body: "Течь", decided: "" };
    const sent = { ...NOTE, description: { ru: "Закрыли" } };
    expect(ownFields(typed, T("note"), sent, undefined, "ru")).toEqual({ ...NOTE, kind: "deviation" });
    const note = withKind(typed, "note", sent, "ru");
    expect(note.body).toBe("Течь");
    expect(ownFields(note, T("note"), sent, undefined, "ru")).toEqual(NOTE);
  });

  it("words another types into «Решили» after the kind was changed here stay there", () => {
    const room = { ...NOTE, kind: "deviation", description: { ru: "Закрыли", en: "Closed" } };
    const note = withKind({ ...draft(room, "deviation"), body: "Течь" }, "note", room, "ru");
    const theirs = { ...room, description: { ru: "Новое" } };
    expect(ownFields(note, undefined, theirs, undefined, "ru")).toEqual({ ...theirs, kind: "note" });
    // there and back: they are seen in the field, and what is in it in the other language stays too
    expect(withKind(note, "deviation", theirs, "ru").decided).toBe("Новое");
    const back = withKind(note, "deviation", ownFields(note, undefined, room, undefined, "ru"), "ru");
    const english = { ...room, description: { en: "New" } };
    expect(ownFields(back, undefined, english, undefined, "ru")).toEqual(english);
  });

  it("an untouched form changes nothing, whatever it spells another way", () => {
    const stored = {
      kind: "parameter",
      label: { ru: "Ток", en: "Current" },
      content: { values: [{ property: "current", amount: 1.5, unit: "A" }] },
      sources: [{ object: "obj:1", object_version: 1, quote: "1,5 А" }],
      confidence: 0.8,
    };
    expect(ownFields(draft(stored, "parameter"), T("parameter"), stored)).toEqual(stored);
  });

  it("a changed field and an emptied one; the text is not one of them", () => {
    const d = draft(NOTE);
    const typed = { ...d, label: "Мачта М-2", body: "текст", values: { ...d.values, tags: [] } };
    expect(ownFields(typed, T("note"), NOTE)).toEqual({
      kind: "note",
      label: { ru: "Мачта М-2" },
      about: [E3],
      basis: "author",
    });
  });

  it("the words of description are the text: neither they nor a gist made of them are a change", () => {
    const moved = { kind: "note", label: { ru: "Датчик" }, basis: "author" };
    const stored = { ...moved, description: { ru: "Ёмкостный" } };
    expect(ownFields(draft(stored), T("note"), stored)).toEqual(stored); // a room of 0.1.0a19
    expect(ownFields(draft(stored), T("note"), moved)).toEqual(moved);
  });

  it("knows which fields of the record a field of the form writes", () => {
    expect(T("parameter")?.form.map((f) => [f.key, storedKeys(f)])).toEqual([
      ["about", ["about"]],
      ["value", ["content"]],
      ["valid", ["valid_from", "valid_to"]],
      ["tags", ["tags"]],
    ]);
  });

  it("one field comes in, the rest stays as it was typed; an emptied one is empty here too", () => {
    const d: Draft = { ...draft(NOTE), summary: "своё" };
    const there = { kind: "note", label: { ru: "Борино" }, about: [E3] };
    expect(withField(d, "label", there, T("note"))).toMatchObject({ label: "Борино", summary: "своё" });
    const emptied = withField(d, "tags", there, T("note"));
    expect(emptied).toMatchObject({ label: "Мачта", summary: "своё" });
    expect(ownFields(emptied, T("note"), NOTE)).not.toHaveProperty("tags");
  });

  it("a source from the room keeps the name of its document on the screen", () => {
    const d: Draft = {
      ...draft(NOTE),
      sources: [{ object: "obj:1", object_version: 1, object_name: "Паспорт.pdf", selectors: [] }],
    };
    const there = { ...NOTE, sources: [{ object: "obj:1", object_version: 1, quote: "отвес" }] };
    expect(withField(d, "sources", there, T("note")).sources).toMatchObject([
      { object: "obj:1", object_name: "Паспорт.pdf", quote: "отвес" },
    ]);
  });

  it("the ordinary draft gets what was typed here, not what the others set", () => {
    const plain = draft(NOTE);
    const was: Draft = { ...plain, label: "Борино", body: "общий" };
    const next: Draft = { ...was, summary: "своё", values: { ...was.values, tags: ["снег"] } };
    expect(overlay({ ...plain, body: "до общего" }, was, next)).toMatchObject({
      label: "Мачта",
      summary: "своё",
      body: "до общего",
      values: { about: [E3], tags: ["снег"] },
    });
  });
});

describe("useSharedFields (spec-28 live-4)", () => {
  /** The form of NOTE beside a text shared with Борис; typed: what stands in it when the text opens. stored: another
   * record of the kind `by`; there: what the room has by then. */
  function form(typed: Partial<Draft> = {}, stored: Body = NOTE, by = T("note"), there = stored) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const sent: Body[] = [];
    const answer = { ms: 0, lost: false }; // how long the answer to a set is on its way; whether it is lost
    const text = new SharedText({
      crystal: "c",
      record: "r",
      room: "R",
      key: "K",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      slot: "ru",
      from: () => stored,
      post: async (body) => {
        sent.push(body);
        if (body.type === "room.set" && answer.ms) await new Promise((done) => setTimeout(done, answer.ms));
        if (body.type === "room.set" && answer.lost) return { ok: false, status: 0, json: null };
        return { ok: true, status: 200, json: null };
      },
    });
    open.push(text);
    text.receive("room.open", {
      room: "R",
      origin: "O",
      update: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(new Y.Doc()))),
      version: 1,
      base: 5,
      base_id: "rev5",
      slot: "ru",
      fields: structuredClone(there),
      you: 1,
      people: [
        { uid: "a", name: "Анна", n: 1, color: 0 },
        { uid: "b", name: "Борис", n: 2, color: 1 },
      ],
    });
    const latest: { current: Draft } = { current: { ...fromPayload(stored, by, "atom"), ...typed } };
    const chosen: string[] = [];
    const show = (next: Draft, keys: string[]) => {
      latest.current = next;
      chosen.push(...keys);
    };
    const hook = renderHook(() => useSharedFields(text, by, latest, show));
    const room = (event: string, data: Body) =>
      act(() => {
        text.receive(event, { room: "R", ...data });
        hook.rerender();
      });
    const type = (over: Partial<Draft>) => {
      latest.current = { ...latest.current, ...over };
      act(() => hook.result.current.changed());
    };
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const sets = () => sent.filter((b) => b.type === "room.set").map((b) => [b.key, b.value]);
    const holds = () => sent.filter((b) => b.type === "room.at").map((b) => b.hold);
    return { ...hook, text, latest, chosen, room, type, wait, sets, holds, answer };
  }
  const boris = { key: "label", value: { ru: "Борино" }, version: 2, from: 2 };

  it("a value another set stands in the form, and is not sent back", async () => {
    const { latest, room, wait, sets } = form();
    room("room.set", boris);
    expect(latest.current.label).toBe("Борино");
    await wait(2000);
    expect(sets()).toEqual([]);
  });

  it("returning with a copy never sends back an older title or summary in the other language", async () => {
    const label = { ru: "Мачта", en: "Mast" };
    const summary = { ru: "Осмотр", en: "Inspection" };
    const copied = { label, summary_plain: { ...summary, en: "Check" } };
    const stored = { ...NOTE, label, summary_plain: summary };
    const { latest, result, room, wait, sets } = form({ copied }, stored);
    const value = { ...label, en: "Main mast" };
    room("room.set", { ...boris, value });
    expect(result.current.own(latest.current)).toMatchObject({ label: value, summary_plain: summary });
    await wait(2000);
    expect(sets()).toEqual([]);
  });

  it("a typed value goes to the others after a pause, once", async () => {
    const { type, wait, sets } = form();
    type({ label: "Мач" });
    await wait(300);
    type({ label: "Мачта М-2" });
    await wait(700);
    expect(sets()).toEqual([]);
    await wait(200);
    expect(sets()).toEqual([["label", { ru: "Мачта М-2" }]]);
    await wait(5000);
    expect(sets()).toHaveLength(1);
  });

  it("the short text that only repeats the title goes with it, the old one never comes back", async () => {
    const named = (ru: string) => ({ label: { ru }, summary_plain: { ru } });
    const { result, latest, type, wait, sets } = form({}, { ...NOTE, ...named("Мачта") });
    const both = (ru: string) => Object.entries(named(ru));
    type({ label: "Мачта М-2" });
    await wait(6000);
    expect(sets()).toEqual(both("Мачта М-2"));
    type({ label: "Мачта М-3" });
    await wait(6000);
    expect(sets()).toEqual([...both("Мачта М-2"), ...both("Мачта М-3")]);
    expect(result.current.own(latest.current)).toMatchObject(named("Мачта М-3"));
  });

  it("a day goes to the others once it is whole; what is no day stays here, and goes with an own save", async () => {
    const { result, latest, type, wait, sets } = form({}, { ...NOTE, valid_from: "2026-11-05" });
    const day = (valid_from: string) => type({ values: { ...latest.current.values, valid_from } });
    for (const typed of ["05.1", "31.02.2026", "2026-02-31"]) {
      day(typed);
      await wait(1000);
      expect(result.current.own(latest.current)).toMatchObject({ valid_from: typed });
    }
    expect(await act(() => result.current.flush())).toBe(false); // left with it: the draft keeps it
    expect(sets()).toEqual([]);
    day("2026-12-07");
    await wait(1000);
    expect(sets()).toEqual([["valid_from", "2026-12-07"]]);
    expect(result.current.rest()).toBe(false);
  });

  it("what was typed before the text opened goes too", async () => {
    const { wait, sets } = form({ summary: "своё" });
    await wait(0);
    expect(sets()).toEqual([["summary_plain", { ru: "своё" }]]);
  });

  it("a typed bibliography never goes into the room, and another's takes nothing from it", async () => {
    const bib = { type: "report", title: "Мачта" };
    const card = { bib: { ...bib, publisher: "Наука", abstract: "Свои слова" }, en: {} };
    const stored = { ...NOTE, kind: "document", bib };
    const { result, text, latest, room, type, wait, sets } = form({ card }, stored);
    const theirs = { ...bib, publisher: "Мир" };
    room("room.set", { key: "bib", value: theirs, version: 2, from: 2 });
    type({ summary: "своё" });
    await wait(2000);
    expect(sets()).toEqual([["summary_plain", { ru: "своё" }]]);
    expect([result.current.rest(), text.aside, text.start.bib]).toEqual([false, {}, theirs]);
    expect(latest.current.card).toEqual(card);
  });

  it("both changed the title: the form shows the other's, the own one is kept to choose", async () => {
    const { text, latest, chosen, room, type, wait, sets, rerender } = form();
    type({ label: "Аннино" });
    room("room.set", boris);
    expect(latest.current.label).toBe("Аннино"); // not taken away under the hand
    await wait(1000);
    expect(latest.current.label).toBe("Борино");
    expect(text.aside).toEqual({ label: { ru: "Аннино" } });
    expect(sets()).toEqual([]);
    await act(async () => void (await text.choose("label", { ru: "Аннино" })));
    rerender();
    expect(latest.current.label).toBe("Аннино");
    expect(chosen).toEqual(["label"]);
    expect(sets()).toEqual([["label", { ru: "Аннино" }]]);
  });

  it("a field is held while the focus is in it, for a minute without a change at most", async () => {
    document.body.innerHTML = `<div class="editor__fields">
      <p data-field="label"><input id="title"></p><p data-field="tags"><input id="tags"></p></div><input id="out">`;
    const focus = (id: string) => act(() => document.getElementById(id)?.focus());
    const { wait, holds, sets, type } = form();
    focus("title");
    await wait(0);
    expect(holds()).toEqual([["label"]]);
    type({ label: "Мачта М-2" });
    focus("tags"); // the value goes at once, then the next field is held
    await wait(0);
    expect(sets()).toEqual([["label", { ru: "Мачта М-2" }]]);
    expect(holds().at(-1)).toEqual(["tags"]);
    focus("out");
    await wait(0);
    expect(holds().at(-1)).toEqual([]);
    focus("title");
    await wait(59_000);
    expect(holds().at(-1)).toEqual(["label"]);
    await wait(2000);
    expect(holds().at(-1)).toEqual([]);
  });

  it("a tag both typed and another took out again does not come back (read-24)", async () => {
    const { latest, room, type, wait, sets } = form();
    const tags = (version: number, ...value: string[]) =>
      room("room.set", { key: "tags", value, version, from: 2 });
    type({ values: { ...latest.current.values, tags: ["ветер", "иней"] } });
    tags(2, "ветер", "иней");
    tags(3, "ветер");
    expect(latest.current.values.tags).toEqual(["ветер"]);
    await wait(2000);
    expect(sets()).toEqual([]);
  });

  it("the same when another put something else into that field: the form has it too (read-25)", async () => {
    const { latest, room, type, wait, sets } = form();
    const tags = (version: number, ...value: string[]) =>
      room("room.set", { key: "tags", value, version, from: 2 });
    type({ values: { ...latest.current.values, tags: ["ветер", "иней"] } });
    tags(2, "ветер", "иней", "снег");
    expect(latest.current.values.tags).toEqual(["ветер", "иней", "снег"]);
    tags(3, "ветер", "снег");
    expect(latest.current.values.tags).toEqual(["ветер", "снег"]);
    await wait(2000);
    expect(sets()).toEqual([]);
  });

  it("the own set comes back before its answer: a tag taken out meanwhile stays out (read-26)", async () => {
    const { latest, room, type, wait, sets, answer } = form();
    const tags = (...value: string[]) => type({ values: { ...latest.current.values, tags: value } });
    answer.ms = 100;
    tags("ветер", "иней", "снег");
    await wait(850);
    expect(sets()).toHaveLength(1);
    tags("ветер", "снег");
    room("room.set", { key: "tags", value: ["ветер", "иней", "снег"], version: 2, from: 1 });
    await wait(2000);
    expect(latest.current.values.tags).toEqual(["ветер", "снег"]);
    expect(sets().slice(1)).toEqual([["tags", ["ветер", "снег"]]]);
  });

  it("the answer to a set is lost: what was typed since goes in over the own value", async () => {
    const { text, latest, room, type, wait, sets, answer } = form();
    Object.assign(answer, { ms: 100, lost: true });
    type({ label: "Мачта М" });
    await wait(850);
    type({ label: "Мачта М-2" });
    await wait(100);
    expect(text.state).toBe("offline");
    answer.lost = false;
    room("room.open", { version: 2, you: 1, fields: { ...NOTE, label: { ru: "Мачта М" } } });
    await wait(1000);
    expect(sets().map(([, value]) => value)).toEqual([{ ru: "Мачта М" }, { ru: "Мачта М-2" }]);
    expect([latest.current.label, text.aside]).toEqual(["Мачта М-2", {}]);
  });

  it("the same with a property of several values: the typed one stays in the text (read-26)", async () => {
    const field = (key: string) => ({ key, path: `qualifiers[property=${key}]`, type: "text" });
    const by = { ...T("note"), form: ["status", "owner"].map(field) } as unknown as Template;
    const record = (status: string, ...owners: string[]) => ({
      ...NOTE,
      qualifiers: [
        { property: "status", value_text: status },
        ...owners.map((value_text) => ({ property: "owner", value_text })),
      ],
    });
    const typed = { values: { status: "новая", owner: "Вера" } };
    const there = record("готово", "Анна", "Пётр");
    const { text, room, wait, sets, answer } = form(typed, record("новая", "Анна", "Пётр"), by, there);
    answer.ms = 100;
    await wait(50);
    const all = { status: "готово", owners: ["Вера", "Пётр"] };
    const now = (value: unknown) => {
      const list = value as { property: string; value_text: string }[];
      const of = (key: string) => list.filter((x) => x.property === key).map((x) => x.value_text);
      return { status: of("status")[0], owners: of("owner").sort() };
    };
    expect(sets().map(([, value]) => now(value))).toEqual([all]);
    room("room.set", { key: "qualifiers", value: sets()[0]?.[1], version: 2, from: 1 });
    await wait(3000);
    expect(sets()).toHaveLength(1);
    expect(now(text.fields.qualifiers)).toEqual(all);
  });

  it("an emptied field takes one value out, never the next one the form did not show (read-25)", async () => {
    const load = (amount: number) => ({ property: "load", amount, unit: "kN" });
    const stored = { kind: "parameter", label: { ru: "Нагрузка" }, content: { values: [load(5), load(4)] } };
    const { latest, room, type, wait, sets } = form({}, stored, T("parameter"));
    const value = (x: object) => type({ values: { ...latest.current.values, value: x } });
    value({ property: "load", amount: null, value_text: null, unit: "kN" });
    await wait(1000);
    const four = { values: [load(4)] };
    room("room.set", { key: "content", value: four, version: 2, from: 1 });
    await wait(2000);
    expect(sets()).toEqual([["content", four]]);
    value(load(6));
    await wait(1000);
    expect(sets().slice(1)).toEqual([["content", { values: [load(6), load(4)] }]]);
  });

  it("one changed the strength, another the thickness: both stand, nothing waits", async () => {
    const v = (property: string, amount: number, unit: string) => ({ property, amount, unit });
    const record = (strength: number, thickness: number) => ({
      kind: "parameter",
      label: { ru: "Стекло" },
      content: { values: [v("strength", strength, "MPa"), v("thickness", thickness, "mm")] },
    });
    const by = T("parameter");
    const { values } = fromPayload(record(5, 4), by, "atom");
    const typed = { values: { ...values, value: v("strength", 6, "MPa") } };
    const { text, latest, wait, sets } = form(typed, record(5, 4), by, record(5, 3));
    await wait(1000);
    expect(sets()).toEqual([["content", record(6, 3).content]]);
    expect(text.aside).toEqual({});
    expect(latest.current.values.value).toMatchObject({ amount: 6 });
  });

  it("the own value that waits has what the others changed beside it, also a new property (read-25)", async () => {
    const field = (key: string) => ({ key, path: `qualifiers[property=${key}]`, type: "text" });
    const by = { ...T("note"), form: ["status", "due", "owner"].map(field) } as unknown as Template;
    const record = (all: Record<string, string>) => ({
      ...NOTE,
      qualifiers: Object.entries(all).map(([property, value_text]) => ({ property, value_text })),
    });
    const there = record({ status: "готово", due: "9 мая", owner: "Вера" });
    const typed = { values: { status: "в работе", due: "1 марта" } };
    const { latest, text, wait } = form(typed, record({ status: "новая", due: "1 марта" }), by, there);
    await wait(1000);
    expect(latest.current.values).toEqual({ status: "готово", due: "9 мая", owner: "Вера" });
    expect(text.aside).toEqual({
      qualifiers: record({ status: "в работе", due: "9 мая", owner: "Вера" }).qualifiers,
    });
  });

  it("a kind chosen here goes with an own save alone, and is not forgotten before it (read-24)", async () => {
    const { result, type, wait, sets } = form();
    expect(result.current.rest()).toBe(false);
    type({ kind: "lesson" });
    await wait(2000);
    expect([result.current.rest(), sets()]).toEqual([true, []]);
  });

  const LEAK = { ...NOTE, kind: "deviation", description: { ru: "Закрыли" } };
  const toNote = (d: Draft) => withKind({ ...d, body: "Течь" }, "note", LEAK, "ru");

  it("the moved «Решили» leaves the room once; what another types there since is theirs", async () => {
    const { result, latest, room, type, wait, sets } = form({}, LEAK);
    type(toNote(latest.current));
    await wait(1000);
    expect(sets()).toEqual([["description", null]]);
    room("room.set", { key: "description", value: null, version: 2, from: 1 });
    // the moved words too, once they are typed anew
    for (const [i, ru] of ["Новое", "Закрыли"].entries()) {
      room("room.set", { key: "description", value: { ru }, version: 3 + i, from: 2 });
      await wait(2000);
      expect(result.current.left(latest.current)).toEqual({ ru });
    }
    expect(sets()).toHaveLength(1);
  });

  it("another is in «Решили» while the kind changes here: their words stand, and nothing gives way", async () => {
    const { text, latest, room, type, wait, sets } = form({}, LEAK);
    room("room.people", { held: { description: 2 } });
    type(toNote(latest.current));
    await wait(1000);
    room("room.set", { key: "description", value: { ru: "Новое" }, version: 2, from: 2 });
    room("room.people", { held: {} });
    await wait(2000);
    expect([sets(), text.aside, text.fields.description]).toEqual([[], {}, { ru: "Новое" }]);
  });

  it("what was typed just now goes before this person leaves; another's field stays here", async () => {
    const { result, latest, room, type, sets } = form();
    const flush = () => act(() => result.current.flush());
    type({ label: "Мачта М-2" });
    expect(result.current.rest()).toBe(true);
    expect(await flush()).toBe(true);
    expect(sets()).toEqual([["label", { ru: "Мачта М-2" }]]);
    expect(result.current.rest()).toBe(false);
    room("room.people", { held: { tags: 2 } });
    type({ values: { ...latest.current.values, tags: ["иней"] } });
    expect(await flush()).toBe(false);
    expect(sets()).toHaveLength(1);
  });

  it("the field another is in, and every field without a connection", () => {
    const { result, text, room, rerender } = form();
    room("room.people", { held: { label: 2 } });
    expect(result.current.holder("label")?.name).toBe("Борис");
    expect(result.current.holder("tags")).toBeNull();
    expect(result.current.shut).toBe(false);
    text.state = "offline";
    rerender();
    expect(result.current.shut).toBe(true);
  });
});
