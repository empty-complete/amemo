// Представление загруженных страниц и подготовка синтетических данных очереди.
import type { components } from "../../api/schema";

export type Item = components["schemas"]["ReviewItem"];
export type Grouping = "time" | "source" | "reason";
export type Row =
  | { kind: "head"; key: string; name: string; count: number; reason?: string }
  | { kind: "item"; item: Item };

/** Порядок групп по причине: сначала то, что дороже ошибки и чаще всего ждёт человека. */
export const REASON_ORDER = [
  "high_risk",
  "warning",
  "semantic_doubt",
  "source_changed",
  "edit",
  "imported",
  "divergence",
  "audit",
  "calibration",
  "semantic",
] as const;

/** Ключ группы пункта при выбранной группировке. */
export function keyOf(it: Item, grouping: Grouping): string {
  return grouping === "reason" ? it.reason : groupKey(it);
}

export const NO_SOURCE = "-";

/** Ключ группы пункта: документ (объект первого источника) или «Без источника». */
export function groupKey(it: Item): string {
  return it.source?.object ?? NO_SOURCE;
}

/** Фильтр по документу (ключ группы) и по записи «о чём» (ссылка в about). */
export function filterItems(items: Item[], f: { object?: string; about?: string }): Item[] {
  return items.filter(
    (it) =>
      (!f.object || groupKey(it) === f.object) &&
      (!f.about || it.ref === f.about || (it.about ?? []).some((a) => a.ref === f.about)),
  );
}

/** Порядок на экране и строки списка. По времени — как пришло; по документам — группы по числу пунктов
 * (больше — выше), «Без источника» последней, внутри группы — по времени. */
export function arrange(
  items: Item[],
  grouping: Grouping,
  names: { none: string; reason?: (r: string) => string },
  totals?: Record<string, number>,
): { ordered: Item[]; rows: Row[] } {
  if (grouping === "time") return { ordered: items, rows: items.map((item) => ({ kind: "item", item })) };
  if (grouping === "reason") {
    // по причине: группы в порядке REASON_ORDER, счётчик — по всей очереди (totals), не только по загруженным
    const ordered: Item[] = [];
    const rows: Row[] = [];
    const rank = (r: string) => {
      const i = (REASON_ORDER as readonly string[]).indexOf(r);
      return i < 0 ? REASON_ORDER.length : i;
    };
    const reasons = [...new Set(items.map((i) => i.reason))].sort((a, b) => rank(a) - rank(b));
    for (const r of reasons) {
      const its = items.filter((i) => i.reason === r);
      rows.push({
        kind: "head",
        key: r,
        reason: r,
        name: names.reason?.(r) ?? r,
        count: Math.max(totals?.[r] ?? 0, its.length),
      });
      for (const item of its) {
        ordered.push(item);
        rows.push({ kind: "item", item });
      }
    }
    return { ordered, rows };
  }
  const groups = new Map<string, Item[]>();
  for (const it of items) {
    const k = groupKey(it);
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  const tail = (k: string) => (k === NO_SOURCE ? 1 : 0);
  const keys = [...groups.keys()].sort(
    (a, b) =>
      tail(a) - tail(b) ||
      (groups.get(b)?.length ?? 0) - (groups.get(a)?.length ?? 0) ||
      nameOf(groups, a, names).localeCompare(nameOf(groups, b, names)),
  );
  const ordered: Item[] = [];
  const rows: Row[] = [];
  for (const k of keys) {
    const its = groups.get(k) ?? [];
    rows.push({ kind: "head", key: k, name: nameOf(groups, k, names), count: its.length });
    for (const item of its) {
      ordered.push(item);
      rows.push({ kind: "item", item });
    }
  }
  return { ordered, rows };
}

function nameOf(groups: Map<string, Item[]>, k: string, names: { none: string }) {
  if (k === NO_SOURCE) return names.none;
  return groups.get(k)?.[0]?.source?.object_name ?? k;
}

/** Документы и объекты очереди для фильтров: имя и число пунктов, по убыванию числа. */
export function facets(items: Item[], names: { none: string }) {
  const docs = new Map<string, { name: string; count: number }>();
  const about = new Map<string, { name: string; count: number }>();
  for (const it of items) {
    const k = groupKey(it);
    const name = k === NO_SOURCE ? names.none : (it.source?.object_name ?? k);
    docs.set(k, { name, count: (docs.get(k)?.count ?? 0) + 1 });
    for (const a of it.about ?? [])
      about.set(a.ref, { name: a.label, count: (about.get(a.ref)?.count ?? 0) + 1 });
  }
  const sorted = (m: Map<string, { name: string; count: number }>) =>
    [...m.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { docs: sorted(docs), about: sorted(about) };
}

/** Следующий после решения. По документам — в той же группе дальше, потом в ней же раньше, потом по экрану;
 * по времени — просто следующий на экране. */
export function nextAfter(ordered: Item[], current: Item, grouping: Grouping): Item | null {
  const i = ordered.indexOf(current);
  if (grouping === "time") return ordered[i + 1] ?? ordered[i - 1] ?? null;
  const k = keyOf(current, grouping);
  const same = (it: Item | undefined) => !!it && it !== current && keyOf(it, grouping) === k;
  const after = ordered.slice(i + 1).find(same);
  if (after) return after;
  const before = [...ordered.slice(0, i)].reverse().find(same);
  return before ?? ordered[i + 1] ?? ordered[i - 1] ?? null;
}
