// The second lock of the Windows app (desktop/src-tauri/src/main.rs, from_page). WebView2 puts the bridge into every
// frame of the window, so the commands want a word that only the page of the service can read. The page calls with the
// word it has; refused, it takes the word of this start of the service and calls once more. An app or a service from
// before the word refuses nothing, and nothing is asked; quitting wants no word at all.
import { ownFetch } from "./renew";

type Word = { word: string };

const WORD = `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/desktop/word`;
/** How long a silent service may hold a press: then the app refuses it, and a late word serves the next one. */
const WAIT_MS = 3000;
let known: Word | undefined;

async function take(): Promise<void> {
  const answer = await ownFetch(WORD, { credentials: "same-origin", cache: "no-store" });
  known = answer.ok ? ((await answer.json()) as Word) : undefined;
}

/** A command of the app, called with the word once the app wants one. */
export async function withWord<T>(command: (word?: Word) => Promise<T>): Promise<T> {
  try {
    return await command(known);
  } catch (refused) {
    if (refused !== "word") throw refused;
    await Promise.race([take().catch(() => {}), new Promise((done) => setTimeout(done, WAIT_MS))]);
    return command(known);
  }
}
