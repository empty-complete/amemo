import { expect, test } from "vitest";
import { remote } from "../../mocks/team";
import { publishTargets } from "./state";

// net-2: «Опубликовать» offers only crystals that take new records from this person and hold no version of the record
test("publish offers only a writable crystal that does not hold the record yet", () => {
  const crystal = (id: string, over: Record<string, unknown> = {}) =>
    ({ id, name: id, main: false, created_at: "2026-12-14T09:00:00Z", remote: remote(over) }) as never;
  const list = [
    crystal("first"),
    crystal("second"),
    crystal("read", { role: "reader" }),
    crystal("off", { sync: false }),
  ];
  expect(publishTargets(list, ["first"]).map((c: { id: string }) => c.id)).toEqual(["second"]);
  expect(publishTargets(list).map((c: { id: string }) => c.id)).toEqual(["first", "second"]);
});
