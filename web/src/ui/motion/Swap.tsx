// A number that changes under the eyes (how many records, what waits), or the short word of a state: the layout takes
// the new one at once, and the old one fades over it. No digits roll. What it says is only the new one. Not for a
// clock, which changes every second, and not for a sentence of several lines.
import { useLayoutEffect, useRef } from "react";
import { play } from "./chips";
import { fadeIn } from "./slide";

export function Swap({ children }: { children: string | number }) {
  const now = useRef<HTMLSpanElement>(null);
  const was = useRef(children);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = children;
    const el = now.current;
    if (!el || before === children) return;
    const comes = fadeIn(el);
    if (!comes) return;
    const old = document.createElement("span");
    old.className = "swap__was";
    old.setAttribute("aria-hidden", "true");
    old.textContent = String(before);
    el.after(old);
    play(old, [{ opacity: 1 }, { opacity: 0 }], 120, "--mv-out").onfinish = () => old.remove();
    // the next number is here before the last one is gone
    return () => {
      comes.cancel();
      old.remove();
    };
  }, [children]);
  return (
    <span className="swap">
      <span ref={now}>{children}</span>
    </span>
  );
}
