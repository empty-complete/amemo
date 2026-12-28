import { useSyncExternalStore } from "react";
import { shortcuts } from "../../app/shortcuts";

export const ENTER_SENDS = true;

const touch = () => window.matchMedia?.("(pointer: coarse)");
function subscribe(change: () => void) {
  const media = touch();
  media?.addEventListener?.("change", change);
  return () => media?.removeEventListener?.("change", change);
}

/** The screen is touched: a field that takes the focus by itself would bring the keyboard over what was opened. */
export const byTouch = () => !!touch()?.matches;

export function useEnterKey() {
  const coarse = useSyncExternalStore(subscribe, () => !!touch()?.matches);
  return ENTER_SENDS && !coarse ? "send" : "enter";
}

export function sends(e: KeyboardEvent, hint: "send" | "enter") {
  return (
    e.key === shortcuts.line.code &&
    !e.shiftKey &&
    !e.altKey &&
    !e.isComposing &&
    e.keyCode !== 229 &&
    (e.ctrlKey !== e.metaKey || (hint === "send" && !e.ctrlKey))
  );
}

/** Some clipboards offer the same image as both a file and an item. */
export function pastedFiles(data: DataTransfer): File[] {
  // Copied cells include HTML and a picture. A copied file can include its name as plain text.
  if (data.getData?.("text/plain").trim() && data.getData("text/html").trim()) return [];
  if (data.files?.length) return Array.from(data.files);
  return Array.from(data.items ?? []).flatMap((item) => {
    const file = item.kind === "file" && item.getAsFile();
    return file ? [file] : [];
  });
}
