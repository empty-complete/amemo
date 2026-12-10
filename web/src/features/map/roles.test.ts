import type { components } from "../../api/schema";
import roles from "../../mocks/fixtures/graph-roles.json";
import type { MapModel, MapNode } from "./model";
import { authorHidden, roleOf, vaultStats } from "./roles";

type Roles = components["schemas"]["GraphRoles"];
const all = roles.all as Roles;
const mine = roles.mine as Roles;
const ref = (key: string) => `atm:0193b7c2-5e1a-7d40-9f2e-0000000009${key.charCodeAt(0).toString(16)}`;

test("a bridge atom: tree stage, verified neighbours, its cyclic group and the bridge counts", () => {
  expect(roleOf(all, ref("X"))).toEqual({
    stage: "sprout",
    neighbours: 2,
    unreviewed: 0,
    group: null,
    core: null,
    bridge: { cyclicGroups: 2, parts: 2 },
  });
});

test("a member of a cyclic group without a tight core; an isolate is a seed", () => {
  const a = roleOf(all, ref("A"));
  expect(a?.stage).toBe("tree");
  expect(a?.group).toEqual({ id: "block:1", size: 3 });
  expect(a?.core).toBeNull();
  expect(a?.bridge).toBeNull();
  expect(roleOf(all, ref("O"))).toMatchObject({ stage: "seed", neighbours: 0, group: null });
});

test("an atom outside the scope has no role", () => {
  expect(roleOf(mine, ref("X"))).toBeNull();
  expect(roleOf(undefined, ref("A"))).toBeNull();
});

test("vault statistics name the peeled 2-core and tight-core atoms precisely", () => {
  expect(vaultStats(all)).toEqual({
    atoms: 32,
    pairs: 9,
    isolated: 24,
    groups: 2,
    twoCore: 7,
    tightCore: 0,
    bridges: 1,
    unreviewed: 0,
  });
});

const node = (id: string, author: MapNode["author"], object = false): MapNode => ({
  id,
  label: id,
  kind: "fact",
  family: object ? "object" : "work",
  status: "verified",
  pending: false,
  object,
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
