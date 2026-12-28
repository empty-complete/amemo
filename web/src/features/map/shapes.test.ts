import { crystalShapes } from "./shapes";

const crystal = (id: string, main = false) => ({ id, name: id, main });

test("up to five crystals get a shape each, the main one keeps circles", () => {
  const plan = crystalShapes([crystal("Основной", true), crystal("Obsidian"), crystal("Манипулятор")]);
  expect([...plan.shapes.values()]).toEqual(["circle", "diamond", "square"]);
  expect(plan.legend().map((r) => `${r.shape} ${r.name}`)).toEqual([
    "circle Основной",
    "diamond Obsidian",
    "square Манипулятор",
  ]);
});

test("nine crystals get a shape each; more share the last one and the legend counts them", () => {
  const nine = [crystal("main", true), ...["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => crystal(id))];
  expect(new Set(crystalShapes(nine).shapes.values()).size).toBe(9);
  const list = [...nine, crystal("i"), crystal("j")];
  const plan = crystalShapes(list);
  expect(new Set(plan.shapes.values()).size).toBe(9);
  expect(plan.shapes.get("main")).toBe("circle");
  expect(plan.shapes.get("h")).toBe("cross");
  expect(plan.shapes.get("j")).toBe("cross");
  expect(plan.legend()).toHaveLength(9);
  expect(plan.legend().at(-1)).toEqual({ shape: "cross", name: "", others: 3 });
  expect(plan.legend(new Set(["h", "j"]))).toEqual([{ shape: "cross", name: "", others: 2 }]);
  expect(plan.legend(new Set(["j"]))).toEqual([{ shape: "cross", name: "j" }]);
});

test("the main crystal keeps circles wherever the switcher puts it", () => {
  const plan = crystalShapes([crystal("a"), crystal("main", true)]);
  expect(plan.shapes.get("main")).toBe("circle");
  expect(plan.legend()[0]).toEqual({ shape: "circle", name: "main" });
});
