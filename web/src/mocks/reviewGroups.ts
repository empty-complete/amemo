import type { components } from "../api/schema";

type Item = components["schemas"]["ReviewItem"];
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
