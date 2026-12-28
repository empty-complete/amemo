// The Windows desktop app (Tauri) around the web UI: its commands are reached through window.__TAURI__. A link with
// target=_blank and window.open reach the shell's new-window hook, which opens a web page in the person's browser;
// open_link does the same and also says when the browser did not open.
import { withWord } from "../api/word";

type Bridge = {
  core: { invoke: (op: string, args: Record<string, unknown>) => Promise<unknown> };
  webview?: { getCurrentWebview: () => { setZoom: (scale: number) => Promise<void> } };
};

/** The desktop app's bridge, or undefined in a browser. Its commands go with the word they want (api/word.ts). */
export function desktop(): Bridge | undefined {
  const app = (window as unknown as { __TAURI__?: Bridge }).__TAURI__;
  if (!app?.core) return app;
  const { core } = app;
  return {
    ...app,
    core: { invoke: (op, args) => withWord((word) => core.invoke(op, { ...args, ...word })) },
  };
}

/** Open an external web page (http or https) in the person's browser from the desktop app. */
export async function openLink(url: string): Promise<void> {
  await desktop()?.core.invoke("open_link", { url });
}

/** «Обновить» in Settings of the desktop app: the app checks and installs the new version now. On Windows it closes
 * before the answer and the new version starts; null — there is no newer version; it did not install — a refusal. */
export async function updateNow(): Promise<string | null> {
  const found = await desktop()?.core.invoke("update_now", {});
  return typeof found === "string" ? found : null;
}

/** The whole page larger or smaller, 1 is as it was made. Only the app can: a browser has its own zoom. */
export async function setZoom(scale: number): Promise<void> {
  await desktop()?.webview?.getCurrentWebview().setZoom(scale);
}

/** «Выйти из amemo»: the app stops the service and the base, and closes. It wants no word (main.rs). */
export async function quitApp(): Promise<void> {
  await desktop()?.core.invoke("quit_app", {});
}
