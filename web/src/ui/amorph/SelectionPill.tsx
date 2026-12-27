// Выбранный пункт списка или вкладки (спецификация, «Элементы»): фон — капсула, которая переезжает к новому пункту
// по кривой формы, а не гаснет на старом и зажигается на новом. Ставится первым ребёнком контейнера с
// position: relative; пункты помечаются data-pill-key. Первое положение — без движения; дальше — CSS-переход
// transform, width и height (кривая и длительность — из переменных оболочки; «уменьшить движение» его снимает).

import { useLayoutEffect, useRef } from "react";

export function SelectionPill({ selected, className }: { selected: string | null; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const pill = ref.current;
    const box = pill?.parentElement;
    if (!pill || !box) return;
    const place = () => {
      const item =
        selected == null
          ? null
          : ([...box.querySelectorAll<HTMLElement>("[data-pill-key]")].find(
              (x) => x.dataset.pillKey === selected,
            ) ?? null);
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
      const x = (r.left - b.left) / scale + box.scrollLeft - box.clientLeft;
      const y = (r.top - b.top) / scale + box.scrollTop - box.clientTop;
      pill.hidden = false;
      pill.style.transform = `translate(${x}px, ${y}px)`;
      pill.style.width = `${r.width / scale}px`;
      pill.style.height = `${r.height / scale}px`;
      // переход включается после первого положения: при появлении капсула не едет из угла
      if (pill.dataset.ready == null) requestAnimationFrame(() => (pill.dataset.ready = ""));
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    return () => ro.disconnect();
  }, [selected]);
  return (
    <span ref={ref} className={className ? `am-pill ${className}` : "am-pill"} aria-hidden="true" hidden />
  );
}
