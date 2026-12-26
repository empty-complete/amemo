import en from "./i18n/en.json";
import ru from "./i18n/ru.json";
import { liveLine, others, sinceTime } from "./state";

const me = "u-me";
const p = (uid: string, name: string, since: string, device?: string) => ({
  uid,
  name,
  since,
  room: null,
  device,
});

test("the line names the first who began; me on this computer is not news", () => {
  expect(liveLine([], me, false, "?")).toBeNull();
  expect(liveLine([p(me, "Я", "1")], me, false, "?")).toBeNull();
  expect(liveLine([p("b", "Борис", "2"), p("a", "Анна", "1")], me, false, "?")).toEqual({
    key: "few",
    names: "Анна, Борис",
  });
  expect(liveLine([p("a", "Анна", "1")], me, false, "?")).toEqual({ key: "one", a: "Анна", since: "1" });
  expect(liveLine([p("a", "Анна", "1")], me, true, "?")?.key).toBe("too");
  const four = ["a", "b", "c", "d"].map((u, i) => p(u, u.toUpperCase(), String(i)));
  expect(liveLine(four, me, false, "?")).toEqual({ key: "many", a: "A", count: 3 });
});

test("my other computer is said only when nobody else edits", () => {
  expect(liveLine([p(me, "Я", "1", "Ноутбук")], me, false, "?")).toEqual({
    key: "you_there",
    name: "Ноутбук",
  });
  expect(liveLine([p(me, "Я", "1", "Ноутбук"), p("a", "Анна", "2")], me, false, "?")?.key).toBe("one");
  expect(others([p(me, "Я", "1", "Ноутбук")], me)).toHaveLength(1);
});

test("a person without a name is someone, and the time is the clock of the person", () => {
  expect(liveLine([{ uid: "x", name: null, since: "1" }], me, false, "Кто-то")).toMatchObject({
    a: "Кто-то",
  });
  expect(sinceTime("2026-12-26T14:05:00Z", "ru")).toMatch(/\d\d:\d\d/);
  expect(sinceTime("nonsense", "ru")).toBeNull();
});

test("the words fit a phone line in both languages, the longest names put in", () => {
  const long = "Александра Константиновна";
  for (const words of [ru.live, en.live]) {
    for (const text of Object.values(words)) {
      const filled = text.replace("{{names}}", `${long}, ${long}`).replace(/\{\{\w+\}\}/g, long.slice(0, 12));
      expect(filled.length).toBeLessThanOrEqual(90);
    }
  }
});
