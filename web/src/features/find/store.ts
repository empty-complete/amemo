// The search window from outside: who opens it and with which words. The window is a piece that comes later than the
// program (FindLazy.tsx): what is typed before it has come waits here and stands in its field afterwards.
import { useEffect, useSyncExternalStore } from "react";
import { cover } from "../../app/covered";
import type { Chip } from "./chips";

export interface Words {
  text: string;
  chips: readonly Chip[];
}
export interface Asked extends Words {
  /** «Открыть в новой вкладке»: the same window over a tab that is not made yet. */
  tab: boolean;
  turn: number;
}

export const LETTERS = 200;
const NOTHING: Words = { text: "", chips: [] };

let asked: Asked | null = null;
let turn = 0;
/** The words and chips of the page of results, while it is the open page. */
let here: Words | null = null;
/** The turn whose window is on the screen: from now on it reads the keys; 0 — none has come. */
let drawn = 0;
/** Typed before the window came; null — nothing was. */
let typed: string | null = null;
let after: (() => void) | undefined;

const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

function early(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  const held = (e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState("AltGraph");
  if (e.key.length === 1 && !held) typed = ((typed ?? "") + e.key).slice(0, LETTERS);
  else if (e.key === "Backspace") typed = (typed ?? "").slice(0, -1);
  else if (e.key === "Escape") findWindow.close();
  else if (e.key !== "Enter") return;
  e.preventDefault();
  e.stopPropagation();
}
const listen = (on: boolean) =>
  on ? window.addEventListener("keydown", early, true) : window.removeEventListener("keydown", early, true);

/** Over another window it does not open: that one is answered first. */
function ask(tab: boolean) {
  if (asked || cover()) return;
  turn += 1;
  asked = { ...((!tab && here) || NOTHING), tab, turn };
  typed = null;
  listen(true);
  emit();
}

export const findWindow = {
  open: () => ask(false),
  /** «+»: what is chosen opens in a new tab. */
  openBeside: () => ask(true),
  /** run: what comes after it, when the window has let go of the focus; it runs also when no window is open. */
  close(run?: () => void) {
    listen(false);
    if (asked && drawn) after = run;
    else run?.();
    if (!asked) return;
    asked = null;
    emit();
  },
  /** Ctrl+K: opens and closes; with the settings open, also over the search, it is their own field. */
  key() {
    const field = cover()?.querySelector<HTMLInputElement>(".setview__nav input");
    if (field) {
      field.focus();
      field.select();
    } else if (asked) findWindow.close();
    else findWindow.open();
  },
  /** The window has come and takes the keys; what was typed for it, null — nothing. */
  arrived(window: number) {
    drawn = window;
    listen(false);
    const letters = typed;
    typed = null;
    return letters;
  },
  /** The window has closed and the focus is back where it was. */
  left(window: number) {
    if (drawn !== window) return;
    drawn = 0;
    // not inside the effect that tells it: a deed may draw at once (app/shell/fold.ts)
    if (after) queueMicrotask(after);
    after = undefined;
  },
};

export const useFindWindow = () => useSyncExternalStore(subscribe, () => asked);

/** The page of results: the window opens with its words and chips. */
export function useWordsHere(text: string, chips: readonly Chip[]) {
  useEffect(() => {
    const words = { text, chips };
    here = words;
    return () => {
      if (here === words) here = null;
    };
  }, [text, chips]);
}
