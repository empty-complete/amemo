// Catalyst's panel goes out over the page, which has its place already: only its picture still leaves.
import { motion, play } from "../../ui/motion/chips";

export function panelOut(panel: HTMLElement | null) {
  const level = motion();
  if (!panel || level === "still" || typeof panel.animate !== "function") return;
  const at = panel.getBoundingClientRect();
  const read = panel.querySelector(".talk__log")?.scrollTop ?? 0;
  const picture = panel.cloneNode(true) as HTMLElement;
  for (const el of [picture, ...picture.querySelectorAll("[id]")]) el.removeAttribute("id");
  picture.inert = true;
  picture.setAttribute("aria-hidden", "true");
  Object.assign(picture.style, {
    position: "fixed",
    zIndex: "42",
    inset: `${at.top}px auto auto ${at.left}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    animation: "none",
    pointerEvents: "none",
  });
  document.body.append(picture);
  const log = picture.querySelector(".talk__log");
  if (log) log.scrollTop = read;
  const way = document.documentElement.dataset.w === "slim" ? "0 24px" : "16px 0";
  const end = level === "move" ? { opacity: 0, translate: way } : { opacity: 0 };
  const gone = play(picture, [{ opacity: 1 }, end], 200, "--mv-out");
  gone.onfinish = () => picture.remove();
  gone.oncancel = () => picture.remove();
}
