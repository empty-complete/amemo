/** Lights the ground of a row or a tab for a moment: the eye finds the one that is spoken of. The style of the row says
 * how [data-lit] looks and how it fades. */
export function lightUp(el: HTMLElement | null) {
  if (!el) return;
  el.setAttribute("data-lit", "");
  setTimeout(() => el.removeAttribute("data-lit"), 600);
}
