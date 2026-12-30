import { searchParams } from "./params";

const NONE = { q: "", crystal: [], kind: [], tag: [], status: [], limit: 20 };

test("the filters of an address: one value or several, an unknown one is no filter", () => {
  expect(searchParams.parse({})).toEqual(NONE);
  expect(searchParams.parse({ status: "needs_review" })).toEqual(NONE);
  const crystal = "0193b000-0000-7000-8000-000000000001";
  expect(
    searchParams.parse({ q: "ветер", crystal: [crystal, "x"], kind: "fact", tag: "метео", period: "week" }),
  ).toEqual({ ...NONE, q: "ветер", crystal: [crystal], kind: ["fact"], tag: ["метео"], period: "week" });
  expect(searchParams.parse({ period: "ages" }).period).toBeUndefined();
  expect(searchParams.parse({ limit: "999" }).limit).toBe(100);
});

test("the authors: also of an older address; without them the choice of the program stands", () => {
  expect(searchParams.parse({}).author).toBeUndefined();
  const programs = ["model:codex.anna", "model:codex.boris", "model:gpt-5.2", "person:a.b", "model:?"];
  const chosen = searchParams.parse({ author: programs });
  expect(chosen.author).toEqual(["model:codex", "model:gpt-5.2", "person:a.b"]);
  expect(searchParams.parse({ author: "all" }).author).toEqual([]);
  expect(searchParams.parse({ author: "ai" }).author).toEqual(["agents", "keeper"]);
  expect(searchParams.parse({ author: ["mine", "person:boris", "strangers"] }).author).toEqual([
    "mine",
    "person:boris",
  ]);
});
