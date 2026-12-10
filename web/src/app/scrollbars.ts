// Scrollbars show while an area scrolls (wheel, keys, touch) as well as on hover (app.css): the scrolled element
// carries data-scrolling for a moment after its last scroll event.
const timers = new WeakMap<Element, number>();

export function watchScrolling(doc: Document = document, idle = 900) {
  doc.addEventListener(
    "scroll",
    (event) => {
      const target = event.target === doc ? doc.documentElement : event.target;
      if (!(target instanceof Element)) return;
      if (!target.hasAttribute("data-scrolling")) target.setAttribute("data-scrolling", "");
      window.clearTimeout(timers.get(target));
      timers.set(
        target,
        window.setTimeout(() => target.removeAttribute("data-scrolling"), idle),
      );
    },
    { capture: true, passive: true },
  );
}
