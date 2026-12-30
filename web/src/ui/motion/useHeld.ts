import { useRef } from "react";

/** What a part showed while it was open, kept for the time it leaves (styles/move.css): a menu, a tip or a window goes
 * away with its own content, even when the state behind it is already empty. */
export function useHeld<T>(value: T, open: boolean): T {
  const held = useRef(value);
  if (open) held.current = value;
  return held.current;
}
