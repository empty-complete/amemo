import { applyTheme, readTheme, toggleTheme } from "./theme";

test("тема пишется в data-theme и класс html", () => {
  applyTheme("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(readTheme()).toBe("dark");
});

test("«как в системе» разрешается по prefers-color-scheme и не хранится", () => {
  applyTheme("system");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(readTheme()).toBe("system");
});

test("без localStorage тема — «как в системе», запись не падает", () => {
  const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(readTheme()).toBe("system");
  expect(() => applyTheme("dark")).not.toThrow();
  spy.mockRestore();
  set.mockRestore();
});

test("страница проявляется в новой теме целиком, а второе нажатие не ждёт её", () => {
  applyTheme("light");
  const seen = () => document.documentElement.dataset.theme;
  const steps: (() => void)[] = [];
  Object.assign(document, {
    startViewTransition: (step: () => void) => {
      steps.push(step);
      return { finished: Promise.resolve(), ready: Promise.reject(new Error("прерван")) };
    },
  });
  onTestFinished(() => void delete (document as Partial<Document>).startViewTransition);

  // второе нажатие пришло раньше первого кадра: остаётся светлая
  toggleTheme();
  expect(seen()).toBe("light");
  toggleTheme();
  for (const step of steps) step();
  expect(seen()).toBe("light");
  expect(readTheme()).toBe("light");

  toggleTheme();
  steps.at(-1)?.();
  expect(seen()).toBe("dark");

  document.documentElement.dataset.move = "still";
  onTestFinished(() => void delete document.documentElement.dataset.move);
  toggleTheme();
  expect(seen()).toBe("light");
});
