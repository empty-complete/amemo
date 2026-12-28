// Выбранный пункт списка или вкладки (спецификация, «Элементы»): фон — капсула, которая переезжает к новому пункту
// по кривой формы, а не гаснет на старом и зажигается на новом. Ставится первым ребёнком контейнера с
// position: relative; пункты помечаются data-pill-key. Первое положение — без движения; дальше — CSS-переход
// transform, width и height (кривая и длительность — из стиля капсулы; «уменьшить движение» его снимает). Едет она
// только за выбором: когда пункты сами стали шире или сдвинулись, капсула сразу под своим.

import { useLayoutEffect, useRef } from "react";

export function SelectionPill({
  selected,
  among,
  className,
}: {
  selected: string | null;
  /** Пункты по порядку, если они появляются и исчезают. */
  among?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: у других пунктов другие места
  useLayoutEffect(() => {
    const pill = ref.current;
    const box = pill?.parentElement;
    if (!pill || !box) return;
    const items = [...box.querySelectorAll<HTMLElement>("[data-pill-key]")];
    const item = selected == null ? undefined : items.find((x) => x.dataset.pillKey === selected);
    let was = "";
    const place = (slides: boolean) => {
      if (!item) {
        pill.hidden = true;
        delete pill.dataset.ready;
        return;
      }
      const b = box.getBoundingClientRect();
      const r = item.getBoundingClientRect();
      // окно, которое открывается с уменьшением, даёт и уменьшенные прямоугольники: капсула меряется без него
      const drawn = box.offsetWidth ? b.width / box.offsetWidth : 1;
      const scale = Math.abs(drawn - 1) > 0.005 ? drawn : 1;
      const left = (r.left - b.left) / scale + box.scrollLeft - box.clientLeft;
      const top = (r.top - b.top) / scale + box.scrollTop - box.clientTop;
      // края по точкам экрана, как у фона самого пункта
      const dots = window.devicePixelRatio || 1;
      const snap = (v: number) => Math.round(v * dots) / dots;
      const x = snap(left);
      const y = snap(top);
      const wide = snap(left + r.width / scale) - x;
      const high = snap(top + r.height / scale) - y;
      const now = `${x} ${y} ${wide} ${high}`;
      if (now === was) return;
      was = now;
      if (!slides) delete pill.dataset.ready;
      pill.hidden = false;
      pill.style.transform = `translate(${x}px, ${y}px)`;
      pill.style.width = `${wide}px`;
      pill.style.height = `${high}px`;
      if (pill.dataset.ready != null) return;
      // переход включается после первого положения: при появлении капсула не едет из угла
      pill.getBoundingClientRect();
      requestAnimationFrame(() => (pill.dataset.ready = ""));
    };
    place(last.current !== selected);
    last.current = selected;
    const ro = new ResizeObserver(() => place(false));
    for (const el of [box, ...items]) ro.observe(el);
    return () => ro.disconnect();
  }, [selected, among]);
  return (
    <span ref={ref} className={className ? `am-pill ${className}` : "am-pill"} aria-hidden="true" hidden />
  );
}
