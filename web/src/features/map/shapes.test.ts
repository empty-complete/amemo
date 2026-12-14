import { crystalShapes } from "./shapes";

const crystal = (id: string, main = false) => ({ id, name: id, main });

test("up to five crystals get a shape each, the main one keeps circles", () => {
  const plan = crystalShapes([crystal("Основной", true), crystal("Obsidian"), crystal("Манипулятор")]);
  expect([...plan.shapes.values()]).toEqual(["circle", "diamond", "square"]);
  expect(plan.legend.map((r) => `${r.shape} ${r.name}`)).toEqual([
    "circle Основной",
    "diamond Obsidian",
    "square Манипулятор",
  ]);
});

test("more than five crystals: the others share one shape and the legend counts them", () => {
  const list = [crystal("main", true), ...["a", "b", "c", "d", "e"].map((id) => crystal(id))];
  const plan = crystalShapes(list);
  expect(new Set([...plan.shapes.values()])).toEqual(new Set(["circle", "diamond"]));
  expect(plan.shapes.get("main")).toBe("circle");
  expect(plan.legend).toEqual([
    { shape: "circle", name: "main" },
    { shape: "diamond", name: "", others: 5 },
  ]);
});
