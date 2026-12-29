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
  if (right <= left || left < 0 || right > width) return { read: width, left: 0, measured: false };
  const read = Math.max(width * MIN_READ, right - left);
  return { read, left: Math.max(0, Math.min(width - read, (left + right - read) / 2)), measured: true };
}

export type PageSize = { w: number; h: number } & ReturnType<typeof pdfFit>;
export type Layout = { widest: number; sizes: Map<number, PageSize> };

/** Текст на листах одной ширины читаем в одном масштабе. Скан и другой формат подгоняем отдельно. */
const common = (size: PageSize, paper: number) => size.measured && size.w === paper;

export function addPage(layout: Layout, n: number, size: PageSize, paper: number): Layout {
  if (layout.sizes.has(n)) return layout;
  const widest = common(size, paper) ? Math.max(layout.widest, size.read) : layout.widest;
  return { widest, sizes: new Map(layout.sizes).set(n, size) };
}

export function pageScale(layout: Layout, n: number, paper: number, room: number) {
  const size = layout.sizes.get(n);
  const read = size && !common(size, paper) ? size.read : Math.max(layout.widest, paper * MIN_READ);
  return room / read;
}

/** Считаем от верха до постоянной линии в окне чтения. Кнопка под листом меняет высоту прокрутки. */
export function pageInView(el: HTMLElement) {
  const frame = el.parentElement;
  const height = frame
    ? frame.getBoundingClientRect().bottom - el.getBoundingClientRect().top
    : el.clientHeight;
  const line = el.scrollTop + height / 2;
  const sheets = el.querySelectorAll<HTMLElement>("[data-page]");
  // Последняя страница может не дойти до линии даже в конце книги.
  if (sheets.length && el.scrollTop + height >= el.scrollHeight - 2) return sheets.length;
  let at = 1;
  for (const sheet of sheets) if (sheet.offsetTop <= line) at = Number(sheet.dataset.page);
  return at;
}
