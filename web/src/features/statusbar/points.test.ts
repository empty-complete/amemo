import { afterEach, expect, test, vi } from "vitest";
import { clearPoints, currentPoint, putPoint, takePoint } from "./points";

afterEach(() => clearPoints());

test("one point at a time: the smallest order is shown, the next one when it leaves", () => {
  const press = vi.fn();
  putPoint({ order: 5, id: "new_member:a", label: "Новый участник: Вера", onPress: press });
  putPoint({ order: 3, id: "asks:a", label: "Заявки: 2", onPress: press });
  expect(currentPoint()?.label).toBe("Заявки: 2");
  takePoint("asks:a");
  expect(currentPoint()?.label).toBe("Новый участник: Вера");
  takePoint("new_member:a");
  expect(currentPoint()).toBeNull();
});

test("the same id replaces its point instead of adding a second", () => {
  const press = vi.fn();
  putPoint({ order: 5, id: "new_member:a", label: "Новый участник: Вера", onPress: press });
  putPoint({ order: 5, id: "new_member:a", label: "Новый участник: Глеб", onPress: press });
  expect(currentPoint()?.label).toBe("Новый участник: Глеб");
  takePoint("new_member:a");
  expect(currentPoint()).toBeNull();
});
