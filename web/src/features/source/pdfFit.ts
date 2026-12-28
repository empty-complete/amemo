// Границы строк в координатах страницы при масштабе 1. Поля листа остаются доступны прокруткой.
type Item = { str: string; width: number; transform: number[] } | { type: string };

export const MIN_READ = 0.75;

export function pdfFit(width: number, items: Item[], origin = 0, unit = 1) {
  let left = width;
  let right = 0;
  for (const item of items) {
    if (!("str" in item) || !item.str.trim() || !item.width) continue;
    const x = ((item.transform[4] ?? 0) - origin) * unit;
    left = Math.min(left, x);
    right = Math.max(right, x + item.width * unit);
  }
  // Скан и текст за краем листа показываем целиком.
  if (right <= left || left < 0 || right > width) return { read: width, left: 0 };
  const read = Math.max(width * MIN_READ, right - left);
  return { read, left: Math.max(0, Math.min(width - read, (left + right - read) / 2)) };
}

export type PageSize = { w: number; h: number } & ReturnType<typeof pdfFit>;
export type Layout = { widest: number; sizes: Map<number, PageSize> };

/** Общий масштаб задаёт самый широкий текст среди уже прочитанных страниц. */
export function addPage(layout: Layout, n: number, size: PageSize): Layout {
  if (layout.sizes.has(n)) return layout;
  return { widest: Math.max(layout.widest, size.read), sizes: new Map(layout.sizes).set(n, size) };
}
