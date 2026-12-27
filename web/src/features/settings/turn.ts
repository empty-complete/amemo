// A phone shows the list of places and the chosen place by turns, a wide window shows both. Whose turn it is belongs to
// the window or to the page /settings: they draw «‹ Настройки» in place of the title.
import { useState } from "react";
import { MENU } from "./store";

export interface Turn {
  /** the list is shown */
  menu: boolean;
  /** the list came back by «‹ Настройки»: it moves in from the left and takes the focus */
  back: boolean;
  show: (menu: boolean) => void;
  up: () => void;
}

export function useTurn(initial: string): Turn {
  const [{ menu, back }, set] = useState({ menu: initial === MENU, back: false });
  return {
    menu,
    back,
    show: (next) => set({ menu: next, back: false }),
    up: () => set({ menu: true, back: true }),
  };
}

export const onPhone = () => !!window.matchMedia?.("(max-width: 40rem)").matches;

/** ref of the row the person came for: once it is drawn, it is in view. */
export const intoView = (row: HTMLElement | null) => row?.scrollIntoView?.({ block: "center" });
