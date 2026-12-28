import { sidebarStore } from "./sidebarRail";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sidebarStore.reload();
});

test("the rail flag is saved on the device and read back", () => {
  expect(sidebarStore.get()).toBe(false);
  sidebarStore.set(true);
  expect(localStorage.getItem("amemo.sidebar.rail")).toBe("1");
  sidebarStore.reload();
  expect(sidebarStore.get()).toBe(true);
  sidebarStore.toggle();
  expect(sidebarStore.get()).toBe(false);
  expect(localStorage.getItem("amemo.sidebar.rail")).toBeNull();
});

test("subscribers hear every change once", () => {
  const heard = vi.fn();
  const stop = sidebarStore.subscribe(heard);
  sidebarStore.set(true);
  sidebarStore.set(true);
  sidebarStore.set(false);
  stop();
  sidebarStore.set(true);
  expect(heard).toHaveBeenCalledTimes(2);
});

test("a page folds the column for a while, and a press on its button wins", () => {
  const heard = vi.fn();
  const stop = sidebarStore.subscribe(heard);
  sidebarStore.fold(true);
  expect(sidebarStore.get()).toBe(true);
  expect(localStorage.getItem("amemo.sidebar.rail")).toBeNull();
  sidebarStore.fold(false);
  expect(sidebarStore.get()).toBe(false);
  sidebarStore.fold(true);
  sidebarStore.toggle();
  expect(sidebarStore.get()).toBe(false);
  sidebarStore.fold(false);
  expect(sidebarStore.get()).toBe(false);
  expect(heard).toHaveBeenCalledTimes(4);
  stop();
});

test("blocked storage keeps the column usable for the session", () => {
  const denied = () => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(denied);
  sidebarStore.reload();
  expect(sidebarStore.get()).toBe(false);
  expect(() => sidebarStore.set(true)).not.toThrow();
  expect(sidebarStore.get()).toBe(true);
  expect(() => sidebarStore.set(false)).not.toThrow();
});
