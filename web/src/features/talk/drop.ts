// A file let go anywhere over the panel is a file of the question.
import { type RefObject, useEffect, useRef, useState } from "react";

/** take left out: nothing can be added now. True while a file hangs over the panel. */
export function useDrop(panel: RefObject<HTMLElement | null>, take?: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const add = useRef(take);
  add.current = take;
  const able = !!take;
  useEffect(() => {
    const el = panel.current;
    if (!el || !able) return;
    const hangs = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    };
    const leaves = (e: DragEvent) => {
      if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) setOver(false);
    };
    const falls = (e: DragEvent) => {
      setOver(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      add.current?.(Array.from(e.dataTransfer.files));
    };
    el.addEventListener("dragover", hangs);
    el.addEventListener("dragleave", leaves);
    el.addEventListener("drop", falls);
    return () => {
      el.removeEventListener("dragover", hangs);
      el.removeEventListener("dragleave", leaves);
      el.removeEventListener("drop", falls);
      setOver(false);
    };
  }, [panel, able]);
  return over;
}
