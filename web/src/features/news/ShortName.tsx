import { useLayoutEffect, useRef, useState } from "react";

/** Leave room for the whole ending. Native ellipsis can hide a comma or leave a dot just before it. */
export function ShortName({ name, comma = false }: { name: string; comma?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const original = useRef<HTMLSpanElement>(null);
  const ending = useRef<HTMLSpanElement>(null);
  const [prefix, setPrefix] = useState<string | null>(null);
  const full = comma ? `${name},` : name;
  const tail = comma ? "…," : "…";
  useLayoutEffect(() => {
    const room = box.current;
    const source = original.current;
    const end = ending.current;
    const text = source?.firstChild;
    if (!room || !source || !end || !text) return;
    const fit = () => {
      const width = room.getBoundingClientRect().width;
      if (!width || source.getBoundingClientRect().width <= width) return setPrefix(null);
      const available = width - end.getBoundingClientRect().width;
      const range = document.createRange();
      range.setStart(text, 0);
      let low = 0;
      let high = full.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        range.setEnd(text, mid);
        if (range.getBoundingClientRect().width <= available) low = mid;
        else high = mid - 1;
      }
      const boundary = new Intl.Segmenter().segment(full).containing(low)?.index ?? low;
      setPrefix(full.slice(0, boundary).replace(/[.\s…]+$/u, ""));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(room);
    observer.observe(source);
    return () => observer.disconnect();
  }, [full]);
  return (
    <span className="news-fit" ref={box} data-cut={prefix !== null || undefined}>
      <span ref={original}>{full}</span>
      <span aria-hidden="true">
        {prefix}
        <span ref={ending}>{tail}</span>
      </span>
    </span>
  );
}
