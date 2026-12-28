import { useEffect, useRef } from "react";

/** Where a letter is a letter: a field, the text in writing, an open menu or window. */
const OWN =
  'input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

/** The single letters of a page (FINAL 12), by code: they work on the Russian layout. Undefined: the letter does
 * nothing here, and goes on to the program. */
export function useLetters(letters: Record<string, (() => void) | undefined>) {
  const now = useRef(letters);
  now.current = letters;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return;
      const press = now.current[e.code];
      if (!press || document.activeElement?.closest(OWN)) return;
      // before the keys of the program: «N» is a quick note everywhere else
      e.preventDefault();
      press();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
