// The native folder dialog of the desktop app (Tauri command pick_folder, desktop/src-tauri/src/main.rs): the page
// of the local service gets only the chosen path. In a browser there is no dialog: the typed path stays.
type Desktop = { core?: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> } };

const desktop = () =>
  typeof window === "undefined" ? undefined : (window as unknown as { __TAURI__?: Desktop }).__TAURI__;

/** The desktop app offers the folder dialog. */
export const canPickFolder = () => typeof desktop()?.core?.invoke === "function";

/** The chosen folder, or null when the person cancelled (or there is no dialog). */
export async function pickFolder(initial?: string | null): Promise<string | null> {
  const app = desktop()?.core;
  if (!app) return null;
  return (await app.invoke<string | null>("pick_folder", { initial: initial?.trim() || null })) ?? null;
}
