// One-time move of values saved under the map's former name «sky» (spec 2026-12-08, part 3). main.tsx imports this
// module first: settings/store.ts and map/prefs.ts read localStorage as soon as they are evaluated.
const DONE = "amemo.migrated.map";
const KEYS: readonly (readonly [string, string])[] = [
  ["amemo.sky.label", "amemo.map.label"],
  ["amemo.sky.scope", "amemo.map.scope"],
];
const PLUGINS: Readonly<Record<string, string>> = {
  "sky.home": "map.home",
  "sky.record": "map.record",
  "sky.entity": "map.entity",
};
const SIDE_TABS = new Set(["sky", "sky.record"]);

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const parse = (text: string | null): unknown => {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export function migrateStorage(store: Store) {
  if (store.getItem(DONE)) return;
  for (const [from, to] of KEYS) {
    const value = store.getItem(from);
    if (value != null && store.getItem(to) == null) store.setItem(to, value);
    store.removeItem(from);
  }
  const off = parse(store.getItem("amemo.core.off"));
  if (Array.isArray(off))
    store.setItem(
      "amemo.core.off",
      JSON.stringify([...new Set(off.map((id) => PLUGINS[String(id)] ?? String(id)))]),
    );
  const side = parse(store.getItem("amemo.side"));
  if (
    side &&
    typeof side === "object" &&
    !Array.isArray(side) &&
    SIDE_TABS.has(String((side as { tab?: unknown }).tab))
  )
    store.setItem("amemo.side", JSON.stringify({ ...side, tab: "map.record" }));
  store.setItem(DONE, "1");
}

try {
  migrateStorage(window.localStorage);
} catch {
  // no storage (private window): nothing was saved under the old names
}
