import { allSent } from "../features/write/submitQueue";
import { quitApp } from "../ui/desktop";

/** The copy of a quick note on the disk waits a quarter of a second for the next letter (QuickWrite). */
const COPY_MS = 400;

/** «Выйти из amemo»: the pages save what they hold, as when a window closes, and it reaches the service before the
 * shell stops it. */
export async function quit() {
  window.dispatchEvent(new Event("pagehide"));
  await Promise.all([allSent(), new Promise((done) => setTimeout(done, COPY_MS))]);
  await quitApp();
}
