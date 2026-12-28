// «Свернуть панель». In a wide window the column becomes the strip of icons and the page slides after its edge; in a
// narrow one the column comes over the page, or goes.
import { flushSync } from "react-dom";
import { slideFrom, travels } from "../../ui/motion/slide";
import { menuStore } from "./menu";
import { sidebarStore } from "./sidebarRail";
import { widthNow } from "./width";

/** Ends the slide that runs now: every part is at its place. */
let settle = () => {};

export function foldColumn() {
  if (widthNow() !== "wide") return menuStore.set(!menuStore.get());
  const column = document.getElementById("sidebar");
  const leaf = document.querySelector<HTMLElement>(".leaf");
  const folds = !sidebarStore.get();
  // the thing with the focus goes with the tree: the button that did it takes the focus
  if (folds && document.activeElement?.closest(".library, .sidebar__author, .sidebargrip"))
    document.querySelector<HTMLElement>(".bar__fold")?.focus();
  if (!column || !leaf || !travels()) return sidebarStore.toggle();
  const before = leaf.getBoundingClientRect().left;
  settle();
  // the words of the column stay where they are while the page comes over them, or opens them
  const width = column.getBoundingClientRect().width;
  column.dataset.folding = folds ? "in" : "out";
  if (folds) column.style.width = `${width}px`;
  flushSync(sidebarStore.toggle);
  const way = leaf.getBoundingClientRect().left - before;
  // the page moves away from the right edge and leaves no gap there
  if (way > 0) leaf.style.boxShadow = `${way}px 0 0 0 var(--background)`;
  leaf.dataset.sliding = "";
  const run = slideFrom(leaf, before);
  settle = () => {
    settle = () => {};
    run?.cancel();
    column.removeAttribute("data-folding");
    column.style.width = "";
    leaf.removeAttribute("data-sliding");
    leaf.style.boxShadow = "";
  };
  const end = settle;
  if (run) run.onfinish = () => end === settle && end();
  else settle();
}
