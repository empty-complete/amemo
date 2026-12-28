// Границы строк в координатах страницы при масштабе 1. Поля листа остаются доступны прокруткой.
type Item = { str: string; width: number; transform: number[] } | { type: string };

export function pdfFit(width: number, items: Item[], origin = 0, unit = 1) {
  let left = width;
  let right = 0;
  for (const item of items) {
    if (!("str" in item) || !item.str.trim() || !item.width) continue;
    const x = ((item.transform[4] ?? 0) - origin) * unit;
    left = Math.min(left, x);
    right = Math.max(right, x + item.width * unit);
  }
  // Скан, выход за край, одно короткое слово: не увеличиваем больше чем вдвое.
  if (right <= left || left < 0 || right > width) return { read: width, left: 0 };
  const read = Math.max(width / 2, right - left);
  return { read, left: Math.max(0, Math.min(width - read, (left + right - read) / 2)) };
}
