// Границы строк в координатах страницы при масштабе 1. Поля листа остаются доступны прокруткой.
type Item = { str: string; width: number; height?: number; transform: number[] } | { type: string };

export const MIN_READ = 0.75;

export function pdfFit(width: number, items: Item[], origin = 0, unit = 1) {
  let left = width;
  let right = 0;
  const heights = new Map<number, number>();
  let letters = 0;
  for (const item of items) {
    if (!("str" in item) || !item.str.trim() || !item.width) continue;
    const x = ((item.transform[4] ?? 0) - origin) * unit;
    left = Math.min(left, x);
    right = Math.max(right, x + item.width * unit);
    const height = (item.height || Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0)) * unit;
    if (Number.isFinite(height) && height > 0) {
      heights.set(height, (heights.get(height) ?? 0) + item.str.length);
      letters += item.str.length;
    }
  }
  // Скан и текст за краем листа показываем целиком.
  if (right <= left || left < 0 || right > width) return { read: width, left: 0, measured: false, min: 0 };
  // Высота средней буквы по числу знаков: заголовок и сноски не задают масштаб основного текста.
  let min = 0;
  for (const [height, count] of [...heights].sort(([a], [b]) => a - b)) {
    letters -= 2 * count;
    if (letters <= 0) {
      min = 11 / height;
      break;
    }
  }
  const read = Math.max(width * MIN_READ, right - left);
  const margin = Math.max(0, Math.min(width - read, (left + right - read) / 2));
  return { read, left: margin, start: left, measured: true, min };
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

export function pageScale(layout: Layout, n: number, paper: number, room: number, readable = true, first = n) {
  const size = layout.sizes.get(n);
  const own = size && !common(size, paper);
  const read = own ? size.read : Math.max(layout.widest, paper * MIN_READ);
  // Соседние листы могут загрузиться раньше страницы цитаты, но не задают размер букв.
  const min = own ? size.min : (layout.sizes.get(first)?.min ?? 0);
  return Math.max(room / read, readable ? min : 0);
}

/** При увеличении широкой страницы в окне сразу видно начало строки, даже в правой колонке. */
export function pickerLeft(size: PageSize, scale: number, width: number) {
  const gap = (width - size.read * scale) / 2;
  return gap < 0 && size.start !== undefined ? size.start * scale - 8 : size.left * scale - Math.max(0, gap);
}

/** Запас разрешения для минимального размера букв. Ограничиваем его и на листе с очень мелким текстом. */
export function drawRatio(draw: number, min: number, zoom: number) {
  return Math.min(2, Math.max(1, (min * zoom) / draw));
}

/** Начало цитаты в долях ширины листа не зависит от масштаба. */
export function quoteLeft(sheet: HTMLElement, fraction: number) {
  return sheet.offsetLeft + fraction * sheet.offsetWidth - 24;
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
