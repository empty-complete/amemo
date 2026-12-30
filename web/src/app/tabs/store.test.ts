import { createTabs, HOME, pageOf, type Tabs } from "./store";

const KEY = "amemo.tabs";

/** The storage of one window, as a Map. */
function box(saved?: string) {
  const kept = new Map<string, string>(saved === undefined ? [] : [[KEY, saved]]);
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

function open({ many = true, store = box(), at = HOME } = {}) {
  const tabs = createTabs({ many, store });
  tabs.start(at);
  return tabs;
}

const page = (tabs: Tabs) => pageOf(tabs.front());
const way = (tabs: Tabs) => tabs.front().entries.map((entry) => entry.href);
const row = (tabs: Tabs) => tabs.get().tabs.map((tab) => pageOf(tab).href);

test("a step after going back cuts the tail; back and forward stop at the ends", () => {
  const tabs = open();
  tabs.push("/ui/a");
  tabs.push("/ui/b");
  tabs.step(-1);
  expect(page(tabs).href).toBe("/ui/a");
  tabs.push("/ui/c");
  expect(way(tabs)).toEqual([HOME, "/ui/a", "/ui/c"]);
  tabs.step(-9);
  expect(page(tabs).href).toBe(HOME);
  tabs.step(9);
  expect(page(tabs).href).toBe("/ui/c");
});

test("a tab name belongs only to the entry that gave it, even with one step", () => {
  const store = box();
  const tabs = open({ store });
  tabs.open("/ui/a", { go: true, name: "Башня" });
  expect(tabs.nameFor(page(tabs).state.__TSR_key)).toBe("Башня");
  tabs.replace("/ui/b");
  expect(tabs.nameFor(page(tabs).state.__TSR_key)).toBeUndefined();
  tabs.tell(page(tabs).state.__TSR_key, "Башня");
  expect(tabs.nameFor(page(tabs).state.__TSR_key)).toBe("Башня");
  tabs.flush();
  const browser = open({ store, many: false, at: "/ui/c" });
  expect(way(browser)).toEqual(["/ui/c"]);
  expect(browser.nameFor(page(browser).state.__TSR_key)).toBeUndefined();
});

test("a rewritten address is the same step with its values, another page in it begins anew", () => {
  const tabs = open({ at: "/ui/documents" });
  const { state, slot } = page(tabs);
  tabs.keep(state.__TSR_key, { memory: { words: "wind" } });
  tabs.replace("/ui/documents?sort=name");
  expect(page(tabs)).toMatchObject({ href: "/ui/documents?sort=name", slot, memory: { words: "wind" } });
  expect(page(tabs).state.__TSR_key).not.toBe(state.__TSR_key);
  expect(tabs.stays(state, page(tabs).state)).toBe(true);
  tabs.replace("/ui/news");
  expect(page(tabs).memory).toBeUndefined();
  expect(way(tabs)).toEqual(["/ui/news"]);
});

test("closing brings the tab seen before to the front, «reopen» takes one closing back", () => {
  const tabs = open();
  const home = tabs.get().front;
  // several opened behind keep the order of the presses
  const b = tabs.open("/ui/b").id;
  const a = tabs.open("/ui/a").id;
  expect(row(tabs)).toEqual([HOME, "/ui/b", "/ui/a"]);
  tabs.show(a);
  tabs.push("/ui/a/more");
  tabs.show(home);
  tabs.close(home);
  expect(tabs.get().front).toBe(a); // not b, its neighbour
  tabs.close(a);
  tabs.close(b);
  // the last one gives way to «Запись», which itself stays
  expect(row(tabs)).toEqual([HOME]);
  const stand = tabs.get().front;
  tabs.close(stand);
  expect(tabs.get().front).toBe(stand);

  tabs.reopen();
  expect(row(tabs)).toEqual(["/ui/b"]);
  tabs.reopen();
  expect(tabs.get().front).toBe(a);
  expect(way(tabs)).toEqual(["/ui/a", "/ui/a/more"]);
  tabs.reopen();
  expect(row(tabs)).toEqual([HOME, "/ui/b", "/ui/a/more"]);
  expect(tabs.reopen()).toEqual([]);
});

test("a page another tab shows is not opened twice; a tab moves in the row", () => {
  const tabs = open();
  const home = tabs.get().front;
  const a = tabs.open("/ui/a?q=ветер", { name: "Ветер", mark: "search" }).id;
  expect(tabs.get().tabs[1]).toMatchObject({ name: "Ветер", mark: "search" });
  expect(tabs.open("/ui/a?q=%D0%B2%D0%B5%D1%82%D0%B5%D1%80")).toEqual({ id: a, made: false });
  expect(tabs.get().front).toBe(home);
  tabs.open("/ui/a?q=ветер", { go: true });
  expect(tabs.get().front).toBe(a);
  tabs.move(a, 0);
  expect(tabs.get().tabs.map((tab) => tab.id)).toEqual([a, home]);
});

test("the tabs are saved after 300 ms and read with their way, scroll, names and closed ones", () => {
  vi.useFakeTimers();
  const store = box();
  const tabs = open({ store });
  tabs.push("/ui/a");
  const key = page(tabs).state.__TSR_key;
  tabs.keep(key, { top: 240, memory: { words: "wind" } });
  tabs.tell(key, "Запись А", "file");
  tabs.close(tabs.open("/ui/b").id);
  expect(store.getItem(KEY)).toBeNull();
  vi.advanceTimersByTime(300);
  vi.useRealTimers();

  const again = open({ store });
  expect(row(again)).toEqual(["/ui/a"]);
  expect(way(again)).toEqual([HOME, "/ui/a"]);
  expect(page(again)).toMatchObject({ top: 240, memory: { words: "wind" } });
  expect(again.front()).toMatchObject({ name: "Запись А", mark: "file" });
  again.reopen();
  expect(page(again).href).toBe("/ui/b");
  // the address of the page in front is this page (a reload); any other one is a page somebody asked for
  expect(row(open({ store, at: "/ui/a" }))).toEqual(["/ui/a"]);
  const asked = open({ store, at: "/ui/c" });
  expect(row(asked)).toEqual(["/ui/a", "/ui/c"]);
  expect(page(asked).href).toBe("/ui/c");
});

test("at most 50 steps and 25 closed tabs, but what one press closed comes back whole", () => {
  const tabs = open();
  for (let i = 0; i < 60; i++) tabs.push(`/ui/${i}`);
  expect(way(tabs)).toHaveLength(50);
  expect(tabs.front().index).toBe(49);
  expect(page(tabs).href).toBe("/ui/59");
  for (let i = 0; i < 30; i++) tabs.close(tabs.open(`/ui/one/${i}`).id);
  expect(tabs.get().closed).toHaveLength(25);
  for (let i = 0; i < 30; i++) tabs.open(`/ui/many/${i}`);
  const before = row(tabs);
  tabs.closeOthers(tabs.get().front);
  expect(row(tabs)).toEqual(["/ui/59"]);
  expect(tabs.reopen()).toHaveLength(30);
  expect(row(tabs)).toEqual(before);
});

test("another person gets tabs of their own; in a browser the page stays without what it kept", () => {
  const store = box();
  const tabs = open({ store });
  tabs.belong("anna");
  tabs.push("/ui/a");
  tabs.belong("boris");
  expect(row(tabs)).toEqual([HOME]);
  tabs.push("/ui/b");
  tabs.flush();
  const again = open({ store });
  expect(page(again).href).toBe("/ui/b");
  again.belong("anna");
  expect(page(again).href).toBe("/ui/a");

  const browser = open({ many: false, at: "/ui/a" });
  browser.belong("anna");
  const { __TSR_key: key } = page(browser).state;
  browser.keep(key, { memory: { words: "wind" } });
  browser.belong("boris");
  expect(page(browser)).toMatchObject({ href: "/ui/a", state: { __TSR_key: key } });
  expect(page(browser).memory).toBeUndefined();
});

test("«Выйти» leaves nothing of the pages in the storage", () => {
  const store = box();
  const tabs = open({ many: false, store });
  tabs.push("/ui/a");
  tabs.flush();
  tabs.forget();
  expect(store.getItem(KEY)).toBeNull();
  expect(way(tabs)).toEqual(["/ui/a"]);
  // a reload and closing the window save what stands: the page that was left is not saved again
  const reload = () => {
    tabs.keep(page(tabs).state.__TSR_key, { top: 120 });
    tabs.flush();
  };
  reload();
  expect(store.getItem(KEY)).toBeNull();
  tabs.belong("anna");
  reload();
  expect(store.getItem(KEY)).not.toBeNull();
  // the same person signs in again: their next page is saved
  tabs.forget();
  tabs.push("/ui/b");
  reload();
  expect(store.getItem(KEY)).not.toBeNull();
});

test.each([
  "{",
  "[]",
  '{"v":2,"people":[]}',
  '{"v":1,"people":[{"owner":"","tabs":[],"front":"x","closed":[]}]}',
])("tabs that cannot be read (%s) are one «Запись»", (saved) => {
  expect(row(open({ store: box(saved) }))).toEqual([HOME]);
});

test("without a storage the tabs live until the window closes", () => {
  const shut = () => {
    throw new Error("denied");
  };
  const tabs = open({ store: { getItem: shut, setItem: shut, removeItem: shut } });
  tabs.push("/ui/a");
  tabs.flush();
  expect(way(tabs)).toEqual([HOME, "/ui/a"]);
});
