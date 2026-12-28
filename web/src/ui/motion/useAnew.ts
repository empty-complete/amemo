// Another content in the same place: the side of a record under another name, the foot of a card that has become its
// result. The place stands, the new content shows; what is there from the beginning is just there.
import { type RefObject, useLayoutEffect, useRef } from "react";
import { fadeIn } from "./slide";

export function useAnew(place: RefObject<HTMLElement | null>, what: string) {
  const was = useRef(what);
  useLayoutEffect(() => {
    if (was.current === what) return;
    was.current = what;
    fadeIn(place.current);
  }, [place, what]);
}
