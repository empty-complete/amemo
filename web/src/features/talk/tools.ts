// What every bubble and card of a talk can reach without its parents passing it on.
import { createContext, useContext } from "react";
import type { MenuPlace } from "../../app/shell/FrameMenu";
import type { Row, Turn } from "./rows";

export type Tools = {
  person: string;
  scope: readonly unknown[];
  /** The client and model that answer. */
  profile: string;
  thread: string | null;
  /** He can be asked now: he is there and answers nothing else. */
  free: boolean;
  /** No program answers: there is no field, and no stop beside it. */
  off: boolean;
  /** The same question once more: as it was where it has no answer yet, as a new one where it has. */
  again: (row: Row) => void;
  /** The service gives an exchange back with its card or group. */
  put: (turn: Turn) => void;
  menu: (row: Row, mine: boolean, place: MenuPlace) => void;
  /** Whose menu is open: the name of its bubble. */
  opened: string | null;
  copy: (text: string) => void;
  /** Brings a card into view whole. */
  reveal: (el: HTMLElement) => void;
  /** The cursor goes back to the field, on a computer. */
  field: () => void;
};

export const TalkTools = createContext<Tools | null>(null);
export function useTools(): Tools {
  const tools = useContext(TalkTools);
  if (!tools) throw new Error("outside of a talk");
  return tools;
}

export const coarse = () => !!window.matchMedia?.("(pointer: coarse)").matches;
/** The name of a bubble in the list. */
export const bubbleOf = (row: string, mine: boolean) => `${row}:${mine ? "me" : "he"}`;
