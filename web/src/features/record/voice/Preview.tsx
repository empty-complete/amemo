// The same flat marks as in Versions, in the place of the text. The editor stays mounted for undo.
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { moveMode } from "../../../ui/motion/effects";
import { ownDescription } from "../../../ui/textOf";
import { type TextStyle, textAttributes } from "../../text/textStyle";
import { MARKS, markedText } from "../../versions/changes";
import { changesIn } from "../../versions/useChanges";
import { Body } from "../Body";
import { RecordText } from "../RecordText";
import { wikiTarget } from "../ref";
import type { Proposal, Target, Writing } from "./text";

/** Several edits can share a mark. Only check them separately when there are fewer places than edits. */
function unmarked(el: Element, text: string, changes: Proposal["changes"]) {
  const places = changesIn(el).length;
  if (!places) return true;
  if (places >= changes.length) return false;
  return changes.some(({ from, to, insert }) => {
    const marked = markedText(text, text.slice(0, from) + insert + text.slice(to));
    return !marked.includes(MARKS.del[0]) && !marked.includes(MARKS.add[0]);
  });
}

/** If only Markdown itself changed (e.g. the level of a heading), show the signs too. */
function literal(source: Target, offer: Proposal) {
  let at = 0;
  const parts = offer.changes.flatMap(({ from, to, insert }) => {
    const gap = source.text.slice(at, from);
    at = to;
    const before = source.text.slice(from, to);
    return [
      gap,
      before && <del key={`old${from}`}>{before}</del>,
      before && insert && " ",
      insert && <ins key={`new${from}`}>{insert}</ins>,
    ];
  });
  return [...parts, source.text.slice(at)];
}

export function Preview({
  view,
  source,
  offer,
  style,
  walk,
}: {
  view: Writing["view"];
  source: Target;
  offer: Proposal;
  style?: TextStyle;
  walk: RefObject<((by: number) => void) | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [plain, setPlain] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    let at = 0;
    const show = (by: number) => {
      const places = changesIn(el);
      if (!places.length) return;
      at = (at + by + places.length) % places.length;
      for (const mark of el.querySelectorAll("[data-at]")) mark.removeAttribute("data-at");
      const here = places[at] ?? [];
      for (const mark of here) {
        mark.setAttribute("data-at", "");
        for (let p = mark.closest("details"); p; p = p.parentElement?.closest("details") ?? null)
          p.open = true;
      }
      const smooth = by && !["fade", "still"].includes(moveMode());
      here[0]?.scrollIntoView?.({ block: "center", behavior: smooth ? "smooth" : "auto" });
    };
    // Body puts the sanitised fragment in place after Markdown has loaded.
    const ready = () => {
      const body = el.querySelector(".prose[data-body]") ?? el.querySelector(".prose");
      if (body && !body.hasChildNodes()) return;
      seen.disconnect();
      if (!plain && unmarked(el, source.text, offer.changes)) return setPlain(true);
      walk.current = show;
      show(0);
    };
    const seen = new MutationObserver(ready);
    seen.observe(el, { childList: true, subtree: true });
    ready();
    return () => {
      seen.disconnect();
      walk.current = null;
    };
  }, [plain, walk, source.text, offer.changes]);

  // Keep the second field of a deviation and the title the page shows only once. Only cached pictures.
  const pictures = { id: view.ref, kept: true };
  const payload = {
    ...(view.payload as Record<string, unknown>),
    ...(!ownDescription(view.payload) && { description: undefined }),
    body: offer.result,
  };
  return (
    <div ref={box} className="voice-preview prose" {...textAttributes(style)}>
      {plain ? (
        <div className="prose voice-preview__plain">{literal(source, offer)}</div>
      ) : source.editor ? (
        <Body
          text={offer.result}
          was={source.text}
          textStyle={style}
          target={wikiTarget}
          pictures={pictures}
        />
      ) : (
        <RecordText payload={payload} base={view.payload} pictures={pictures} />
      )}
    </div>
  );
}
