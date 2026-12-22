// The native folder dialog of the desktop app (Tauri command pick_folder, desktop/src-tauri/src/main.rs): the page
// of the local service gets only the chosen path. In a browser there is no dialog: the typed path stays. A shell that
// refuses the command (an older app showing a newer service page) is remembered for the session: the button goes
// away and the person is told to type the path.
import { useState, useSyncExternalStore } from "react";

type Desktop = { core?: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> } };

const desktop = () =>
  typeof window === "undefined" ? undefined : (window as unknown as { __TAURI__?: Desktop }).__TAURI__;

let broken = false;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** The desktop app offers the folder dialog (and it has not failed in this session). */
export const canPickFolder = () => !broken && typeof desktop()?.core?.invoke === "function";

/** The chosen folder, or null when the person cancelled; a refusal of the shell rejects. */
export async function pickFolder(initial?: string | null): Promise<string | null> {
  const app = desktop()?.core;
  if (!app) return null;
  return (await app.invoke<string | null>("pick_folder", { initial: initial?.trim() || null })) ?? null;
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
