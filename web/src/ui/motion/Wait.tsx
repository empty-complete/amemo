// The grey place of what is still asked. It shows after 150 ms, so a quick answer has no flash (.waits in
// styles/move.css); once it was seen, what takes its place comes by its opacity.
import { type HTMLAttributes, type RefObject, useLayoutEffect, useRef } from "react";
import { fadeIn } from "./slide";

const SEEN = 150;

/** For a grey place of its own making: the ref of its box. */
export function useWait<T extends HTMLElement>(): RefObject<T | null> {
  const box = useRef<T>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const from = performance.now();
    // before the box goes: who stands beside it now has not come in its place
    return () => {
      const place = el?.parentElement;
      if (!place || performance.now() - from < SEEN) return;
      const stood = new Set(place.children);
      queueMicrotask(() => {
        if (el.isConnected) return;
        const came = [...place.children].filter((x) => !stood.has(x)).slice(0, 10);
        for (const x of came) fadeIn(x as HTMLElement);
      });
    };
  }, []);
  return box;
}

export function Wait({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const box = useWait<HTMLDivElement>();
  return <div {...rest} ref={box} className={className ? `waits ${className}` : "waits"} />;
}
