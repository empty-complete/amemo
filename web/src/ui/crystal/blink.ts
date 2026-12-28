// Каталист моргает раз в 5–8 секунд, каждый раз через другое время: ровное моргание выглядит механизмом.
// Только признак на фигуре, сами глаза закрывает crystal.css.
import { type RefObject, useEffect } from "react";

export const BLINK_MS = 120;
const waitMs = () => 5000 + Math.random() * 3000;

export function useBlink(root: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    if (!on) return;
    let timer = 0;
    const wait = () => {
      timer = window.setTimeout(() => {
        if (!document.hidden) root.current?.setAttribute("data-blink", "");
        timer = window.setTimeout(() => {
          root.current?.removeAttribute("data-blink");
          wait();
        }, BLINK_MS);
      }, waitMs());
    };
    wait();
    const el = root.current;
    return () => {
      window.clearTimeout(timer);
      el?.removeAttribute("data-blink");
    };
  }, [root, on]);
}
