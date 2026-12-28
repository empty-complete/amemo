import { type RefObject, useLayoutEffect, useRef } from "react";

/** Leave room for both curves if the edge of the screen would cut a little step into a straight side. */
export function footprint(start: number, end: number, right: boolean, viewport: number, unit: number) {
  const edge = 8 * unit;
  const step = 18 * unit;
  const width = Math.min(Math.max(352 * unit, end - start), viewport - 2 * edge);
  let left = Math.max(edge, Math.min(right ? end - width : start, viewport - width - edge));
  if (left < start && start - left < step && end - start + step <= width) {
    left = Math.max(edge, start - step);
  }
  return { left, width };
}

/** Same eight corners at either end of the transition. A side shared with the button has no step. */
function outline(
  left: number,
  right: number,
  top: number,
  base: number,
  start: number,
  end: number,
  bottom: number,
  unit: number,
) {
  const r = Math.min(10 * unit, base - top);
  const foot = 8 * unit;
  const a = Math.min(unit, (start - left) / 18);
  const b = Math.min(unit, (right - end) / 18);
  return [
    `M${left} ${top + r} Q${left} ${top} ${left + r} ${top}`,
    `H${right - r} Q${right} ${top} ${right} ${top + r}`,
    `V${base - 10 * b} Q${right} ${base} ${right - 10 * b} ${base}`,
    `H${end + 8 * b} Q${end} ${base} ${end} ${base + 8 * b}`,
    `V${bottom - foot} Q${end} ${bottom} ${end - foot} ${bottom}`,
    `H${start + foot} Q${start} ${bottom} ${start} ${bottom - foot}`,
    `V${base + 8 * a} Q${start} ${base} ${start - 8 * a} ${base}`,
    `H${left + 10 * a} Q${left} ${base} ${left} ${base - 10 * a}Z`,
  ].join(" ");
}

/** Mounted in the popover, so the pressed ground stays under the outline until the exit finishes. */
export function Outline({ by, right }: { by: RefObject<HTMLButtonElement | null>; right: boolean }) {
  const art = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const button = by.current;
    const bar = button?.closest(".sbar");
    const svg = art.current;
    const pop = svg?.closest<HTMLElement>(".small-pop");
    const path = svg?.querySelector("path");
    if (!button || !bar || !svg || !pop || !path) return;
    const draw = () => {
      const rect = button.getBoundingClientRect();
      if (!rect.width) return;
      const line = bar.getBoundingClientRect();
      const unit = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
      const l = Math.floor(rect.left);
      const r = Math.ceil(rect.right);
      const { left, width } = footprint(l, r, right, window.innerWidth, unit);
      pop.style.setProperty("--small-left", `${left}px`);
      pop.style.setProperty("--small-bottom", `${window.innerHeight - line.top}px`);
      pop.style.width = `${width}px`;
      const h = pop.offsetHeight;
      const base = h - 0.5;
      const bottom = base + line.height - 2 * unit;
      const start = Math.max(0, l - left) + 0.5;
      const end = Math.min(width, r - left) - 0.5;
      const open = outline(0.5, width - 0.5, 0.5, base, start, end, bottom, unit);
      const shut = outline(start, end, base - 1, base, start, end, bottom, unit);
      pop.style.setProperty("--small-open", `path("${open}")`);
      pop.style.setProperty("--small-shut", `path("${shut}")`);
      pop.style.setProperty("--small-from", `inset(0 ${width - end}px 100% ${start}px)`);
      const before = path.getAttribute("d");
      path.setAttribute("d", open);
      // Only opening and closing travel. A new measurement belongs to the new words at once.
      if (before && before !== open && !pop.hasAttribute("data-exiting")) {
        for (const animation of path.getAnimations()) animation.finish();
      }
      // The button shows through. Cover just its rim so no seam can show between the two grounds.
      const x = rect.left - left + 2;
      const y = h + rect.top - line.top + 2;
      const w = rect.width - 4;
      const k = rect.height - 4;
      const c = 4 * unit;
      const hole = `M${x} ${y}v${k - c}l${c} ${c}h${w - 2 * c}l${c} ${-c}V${y}Z`;
      svg.style.clipPath = `path(evenodd, "M0 0H${width}V${bottom + 1}H0Z${hole}")`;
    };
    button.dataset.foot = "";
    draw();
    const watch = new ResizeObserver(draw);
    watch.observe(button);
    watch.observe(pop);
    watch.observe(bar);
    window.addEventListener("resize", draw);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", draw);
      delete button.dataset.foot;
    };
  }, [by, right]);
  return (
    <>
      <div className="small__cast" aria-hidden="true" />
      <svg ref={art} className="small__shape" aria-hidden="true">
        <path />
      </svg>
    </>
  );
}
