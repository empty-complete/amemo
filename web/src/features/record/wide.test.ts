import { reachWide } from "./wide";

function box(tag: string, className: string, inside: number, width: number) {
  const el = document.createElement(tag);
  el.className = className;
  Object.defineProperty(el, "scrollWidth", { value: inside });
  Object.defineProperty(el, "clientWidth", { value: width });
  return el;
}

test("a wide table, formula or block of code is reached with Tab; one that fits is not", () => {
  const text = document.createElement("div");
  const wide = [
    box("div", "prose__table", 900, 358),
    box("span", "katex-display", 500, 358),
    box("pre", "", 700, 358),
  ];
  const fits = box("span", "katex-display", 200, 358);
  fits.tabIndex = 0;
  text.append(...wide, fits);
  reachWide(text)();
  expect(wide.map((el) => el.getAttribute("tabindex"))).toEqual(["0", "0", "0"]);
  expect(fits.hasAttribute("tabindex")).toBe(false);
});
