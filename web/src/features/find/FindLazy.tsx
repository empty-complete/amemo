// The search window beside the program: its piece comes while the page is idle, and with it the list «Недавние».
import { useEffect, useState } from "react";
import { Leaving } from "../../ui/Leaving";
import type * as Piece from "./FindWindow";
import { findWindow, useFindWindow } from "./store";

const LATEST_MS = 4000;
/** When the page has nothing to do; WebKit does not tell that. */
function whenIdle(run: () => void) {
  if (typeof window.requestIdleCallback !== "function") {
    const timer = setTimeout(run, LATEST_MS / 4);
    return () => clearTimeout(timer);
  }
  const id = window.requestIdleCallback(run, { timeout: LATEST_MS });
  return () => window.cancelIdleCallback(id);
}

export function FindLazy() {
  const asked = useFindWindow();
  const [piece, setPiece] = useState<typeof Piece | null>(null);
  const wanted = !!asked;
  useEffect(() => {
    if (piece) return;
    // asked for and not to be had: the keys go back to the page, and the next press asks again
    const load = () =>
      void import("./FindWindow").then(setPiece, () => {
        if (wanted) findWindow.close();
      });
    if (!wanted) return whenIdle(load);
    load();
  }, [piece, wanted]);
  useEffect(() => () => findWindow.close(), []);
  return (
    <>
      {piece && <piece.Seeing />}
      <Leaving>{asked && piece && <piece.default key={asked.turn} asked={asked} />}</Leaving>
    </>
  );
}
