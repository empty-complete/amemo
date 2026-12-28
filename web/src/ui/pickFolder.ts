// The native folder dialog of the desktop app (Tauri command pick_folder, desktop/src-tauri/src/main.rs): the page
// of the local service gets only the chosen path. In a browser there is no dialog: the typed path stays. A shell that
// refuses the command (an older app showing a newer service page) is remembered for the session: the button goes
// away and the person is told to type the path.
import { useState, useSyncExternalStore } from "react";
import { desktop } from "./desktop";
import { inDesktop } from "./pickFiles";

let broken = false;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** The desktop app offers the folder dialog (and it has not failed in this session). */
export const canPickFolder = () => !broken && inDesktop();

/** The chosen folder, or null when the person cancelled; a refusal of the shell rejects. */
export async function pickFolder(initial?: string | null): Promise<string | null> {
  const app = desktop()?.core;
  if (!app) return null;
  const path = await app.invoke("pick_folder", { initial: initial?.trim() || null });
  return typeof path === "string" ? path : null;
}

/** The dialog for a button: open while a dialog is up (a second press does nothing), failed after a refusal. */
export function useFolderPicker() {
  const available = useSyncExternalStore(subscribe, canPickFolder, () => false);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const pick = async (initial?: string | null): Promise<string | null> => {
    if (open) return null;
    setOpen(true);
    setFailed(false);
    try {
      return await pickFolder(initial);
    } catch {
      broken = true;
      for (const f of subs) f();
      setFailed(true);
      return null;
    } finally {
      setOpen(false);
    }
  };
  return { available, open, failed, pick };
}
