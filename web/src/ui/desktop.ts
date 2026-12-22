// The Windows desktop app (Tauri) around the web UI: its commands are reached through window.__TAURI__. A link with
// target=_blank does not leave the app's webview, so external pages open through the app (open_link).
type Bridge = { core: { invoke: (op: string, args: Record<string, string>) => Promise<unknown> } };

/** The desktop app's bridge, or undefined in a browser. */
export function desktop(): Bridge | undefined {
  return (window as unknown as { __TAURI__?: Bridge }).__TAURI__;
}

/** Open an external web page (http or https) in the person's browser from the desktop app. */
export async function openLink(url: string): Promise<void> {
  await desktop()?.core.invoke("open_link", { url });
}
