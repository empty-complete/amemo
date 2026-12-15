// Слой состояния (спецификация, «Что берём у образца», п. 5): наведение — 8 % цвета текста поверх элемента, нажатие —
// круг 10 %, который расходится от точки нажатия. Ставится последним ребёнком элемента с position: relative;
// скругление берёт у него (border-radius: inherit). Цвет — currentColor элемента, поэтому подходит любой поверхности.

import { useEffect, useRef } from "react";

const RIPPLE_HOLD = 300 + 200;

export function StateLayer() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const layer = ref.current;
    const host = layer?.parentElement;
    if (!layer || !host) return;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || host.matches(":disabled, [aria-disabled='true'], [data-disabled]")) return;
      const r = host.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      // радиус — до дальнего угла: круг накрывает элемент целиком
      const size = 2 * Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
      const ripple = document.createElement("span");
      ripple.className = "am-ripple";
      ripple.style.left = `${x}px`;
      ripple.style.top = `${y}px`;
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      layer.appendChild(ripple);
      const release = () => {
        ripple.dataset.out = "";
        window.setTimeout(() => ripple.remove(), RIPPLE_HOLD);
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", release);
      };
      window.addEventListener("pointerup", release);
      window.addEventListener("pointercancel", release);
    };
    host.addEventListener("pointerdown", down);
    return () => host.removeEventListener("pointerdown", down);
  }, []);
  return <span ref={ref} className="am-state" aria-hidden="true" />;
}
