// The keyboard of a phone takes a half of the window. Android gives the page the rest (interactive-widget in index.html);
// iOS lays the keyboard over the page and moves what is seen of it: the bar with «Готово» goes along (--view-top). The
// status bar gives its place to the text meanwhile (page.css).
import { useEffect } from "react";

/** A keyboard is at least this high; the bars of a browser that come and go are lower. */
const KEYBOARD = 160;

export function useKeyboard() {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view || !window.matchMedia?.("(pointer: coarse)").matches) return;
    const root = document.documentElement;
    let whole = { width: window.innerWidth, height: window.innerHeight };
    const look = () => {
      // turned on its side it is another window
      if (window.innerWidth !== whole.width) whole = { width: window.innerWidth, height: window.innerHeight };
      whole.height = Math.max(whole.height, window.innerHeight);
      // a page made larger with two fingers is seen in part too, and has no keyboard
      const up = view.scale === 1 && whole.height - view.height > KEYBOARD;
      root.toggleAttribute("data-keyboard", up);
      root.style.setProperty("--view-top", up ? `${Math.round(view.offsetTop)}px` : "0px");
    };
    look();
    view.addEventListener("resize", look);
    view.addEventListener("scroll", look);
    return () => {
      view.removeEventListener("resize", look);
      view.removeEventListener("scroll", look);
      root.removeAttribute("data-keyboard");
      root.style.removeProperty("--view-top");
    };
  }, []);
}
