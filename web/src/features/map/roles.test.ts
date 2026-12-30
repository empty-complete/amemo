import type { MapModel, MapNode } from "./model";
import { authorHidden } from "./roles";

const node = (id: string, author: MapNode["author"], object = false): MapNode => ({
  id,
  label: id,
  kind: "fact",
  family: object ? "object" : "work",
  status: "verified",
  degree: 1,
  depth: 0,
  r: 1,
  author,
});

test("author scope hides records of other authors, objects included; All hides nothing", () => {
  const nodes = [
    node("a", "owner"),
    node("x", "agent"),
    node("p", "person"),
    node("u", "unknown"),
    node("e", "agent", true),
    node("o", "owner", true),
    node("k", "keeper"),
  ];
  const model = { nodes } as unknown as MapModel;
  expect([...authorHidden(model, "all")]).toEqual([]);
  expect([...authorHidden(model, "mine")]).toEqual(["x", "p", "u", "e", "k"]);
  expect([...authorHidden(model, "agents")]).toEqual(["a", "p", "u", "o", "k"]);
  expect([...authorHidden(model, "keeper")]).toEqual(["a", "x", "p", "u", "e", "o"]);
  expect([...authorHidden(model, "ai")]).toEqual(["a", "p", "u", "o"]);
});
