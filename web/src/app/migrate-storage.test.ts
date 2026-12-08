import { migrateStorage } from "./migrate-storage";

class Memory {
  private data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

test("values saved under the old name move to the memory map's names", () => {
  const store = new Memory();
  store.setItem("amemo.sky.label", "48");
  store.setItem("amemo.sky.scope", '{"tag":["wind"]}');
  store.setItem("amemo.core.off", '["sky.home","sky.entity","other"]');
  store.setItem("amemo.side", '{"width":500,"tab":"sky","collapsed":true}');
  migrateStorage(store);
  expect(store.getItem("amemo.map.label")).toBe("48");
  expect(store.getItem("amemo.map.scope")).toBe('{"tag":["wind"]}');
  expect(store.getItem("amemo.sky.label")).toBeNull();
  expect(store.getItem("amemo.sky.scope")).toBeNull();
  expect(JSON.parse(store.getItem("amemo.core.off") ?? "null")).toEqual(["map.home", "map.entity", "other"]);
  expect(JSON.parse(store.getItem("amemo.side") ?? "null")).toEqual({
    width: 500,
    tab: "map.record",
    collapsed: true,
  });
});

test("the plugin-era tab name moves too", () => {
  const store = new Memory();
  store.setItem("amemo.side", '{"tab":"sky.record"}');
  migrateStorage(store);
  expect(store.getItem("amemo.side")).toBe('{"tab":"map.record"}');
});

test("a value already saved under the new name wins, and the move runs only once", () => {
  const store = new Memory();
  store.setItem("amemo.map.label", "24");
  store.setItem("amemo.sky.label", "48");
  migrateStorage(store);
  expect(store.getItem("amemo.map.label")).toBe("24");
  store.setItem("amemo.core.off", '["sky.record"]');
  migrateStorage(store);
  expect(store.getItem("amemo.core.off")).toBe('["sky.record"]');
});

test("unreadable saved values stay as they are", () => {
  const store = new Memory();
  store.setItem("amemo.core.off", "{broken");
  store.setItem("amemo.side", "[]");
  migrateStorage(store);
  expect(store.getItem("amemo.core.off")).toBe("{broken");
  expect(store.getItem("amemo.side")).toBe("[]");
});
