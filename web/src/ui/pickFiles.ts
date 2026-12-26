// The native dialog of «Добавить» in the desktop app (Tauri command pick_documents, desktop/src-tauri/src/main.rs):
// files, one folder or one file. The page never gets a path: the app writes the chosen paths under a single-use
// ticket and answers its id, which the page sends to the service (POST /documents/add). An app older than the page
// does not know the command: the page then says «Обновите приложение.» and draws no path field (literature spec,
// section 6.2).
import { desktop } from "./desktop";

export type PickKind = "files" | "folder" | "file";

/** The page runs inside the desktop app. */
export const inDesktop = () => typeof window !== "undefined" && typeof desktop()?.core?.invoke === "function";

export class OldApp extends Error {
  constructor() {
    super("the desktop app does not know pick_documents");
  }
}

/** The id of the ticket with the chosen paths; null when the person cancelled; OldApp when the app is older. */
export async function pickFiles(kind: PickKind = "files"): Promise<string | null> {
  const app = desktop()?.core;
  if (!app) return null;
  try {
    const ticket = await app.invoke("pick_documents", { kind });
    return typeof ticket === "string" ? ticket : null;
  } catch (e) {
    // Tauri refuses an unknown command (and one the capability does not allow) with a text about the command
    if (/pick_documents|not found|not allowed/i.test(String(e))) throw new OldApp();
    throw e;
  }
}
