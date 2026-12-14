// Цвета темы для шейдера: переменная CSS → sRGB 0–255. Любой формат цвета (oklch, color-mix) разбирает сам
// браузер: вычисленный цвет пробного элемента рисуется в холст 1×1 и читается обратно.
import type { Rgb } from "./renderer";

let ctx: CanvasRenderingContext2D | null | undefined;

export function cssColor(el: Element, expr: string, fallback: Rgb): Rgb {
  try {
    const probe = document.createElement("span");
    probe.style.cssText = `position:absolute;visibility:hidden;color:${expr}`;
    el.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    if (ctx === undefined) {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      ctx = c.getContext("2d", { willReadFrequently: true });
    }
    if (!ctx || !color) return fallback;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return d[3] ? [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0] : fallback;
  } catch {
    return fallback;
  }
}
