import { COMMANDS, commandHints } from "./commands";

test("a slash lists every command and a prefix narrows the list", () => {
  expect(commandHints("/")).toEqual([...COMMANDS]);
  expect(commandHints("/re")).toEqual(["research"]);
  expect(commandHints("/deep_revision")).toEqual([]);
  expect(commandHints("/team ")).toEqual([]);
  expect(commandHints("hello /")).toEqual([]);
  expect(commandHints("")).toEqual([]);
});
