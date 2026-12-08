import { distinctSummary } from "./summary";

test("a summary equal to the title, ignoring spaces and a trailing ellipsis, is not shown", () => {
  expect(distinctSummary("Купить хлеб", "Купить хлеб ")).toBe("");
  expect(distinctSummary("Проект с авто…", "Проект с авто")).toBe("");
  expect(distinctSummary("Купить хлеб", "Хлеб нужен к ужину")).toBe("Хлеб нужен к ужину");
  expect(distinctSummary("Купить хлеб", "")).toBe("");
});
