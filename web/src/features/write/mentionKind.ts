// Which kind of atom `@` marks in the quick capture: chosen in Settings, «person» by default. Kept on this device
// next to the folder for new notes (the capture settings of this interface).
import { useSyncExternalStore } from "react";

const KEY = "amemo.capture.mention-kind";
export const DEFAULT_MENTION_KIND = "person";
const changed = "amemo:mention-kind";
let temporary: string | null = null;

function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

export function mentionKind(): string {
  if (temporary) return temporary;
  try {
    return window.localStorage.getItem(KEY) || DEFAULT_MENTION_KIND;
  } catch {
    return DEFAULT_MENTION_KIND;
  }
}

export function setMentionKind(kind: string) {
  try {
    window.localStorage.setItem(KEY, kind);
    temporary = null;
  } catch {
    temporary = kind; // without storage the choice lives until reload
  }
  window.dispatchEvent(new Event(changed));
}

export function useMentionKind(): [string, (kind: string) => void] {
  return [useSyncExternalStore(subscribe, mentionKind), setMentionKind];
}
