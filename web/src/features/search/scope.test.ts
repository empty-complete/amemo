import { readScope } from "./scope";

test("a leading ! switches to Mine and is not part of the query", () => {
  expect(readScope("!закладка")).toEqual({ q: "закладка", scope: "mine" });
  expect(readScope("  ! две идеи")).toEqual({ q: "две идеи", scope: "mine" });
  expect(readScope("!")).toEqual({ q: "", scope: "mine" });
});

test("a quoted or trailing ! stays literal, and nothing else is an alias", () => {
  expect(readScope('"!важно"')).toEqual({ q: '"!важно"', scope: null });
  expect(readScope("Работает!")).toEqual({ q: "Работает!", scope: null });
  expect(readScope("мои заметки")).toEqual({ q: "мои заметки", scope: null });
  expect(readScope("mine: notes")).toEqual({ q: "mine: notes", scope: null });
});
