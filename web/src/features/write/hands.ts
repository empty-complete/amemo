// Which window of this browser types a text. Two windows do not write over each other, and a text whose window is gone
// is ended by one that lives. A window holds a lock of its name as long as it is there, however it goes. A page over
// plain http has no locks: there a text is left when no letter came for two minutes.
import { newDraftId } from "./drafts";

/** This window. */
export const HAND = newDraftId();
const LEFT_MS = 120_000;

const locks = (): LockManager | undefined => (typeof navigator === "undefined" ? undefined : navigator.locks);
const nameOf = (hand: string) => `amemo.hand:${hand}`;
void locks()
  ?.request(nameOf(HAND), () => new Promise<void>(() => {}))
  .catch(() => undefined);

type Held = { hand?: string; at: number };

/** Asked once, for any number of texts: is the window there that types this one? */
export async function livingHands(): Promise<(text: Held) => boolean> {
  const found = await locks()
    ?.query()
    .catch(() => undefined);
  const names = found && new Set(found.held?.map((x) => x.name));
  return ({ hand, at }) =>
    hand === HAND || (names ? names.has(nameOf(hand ?? "")) : Date.now() - at < LEFT_MS);
}

/** One window at a time does this work; another that comes meanwhile leaves it to the first. */
export async function alone(work: () => Promise<void>): Promise<void> {
  const all = locks();
  if (!all) return work();
  await all.request("amemo.leftovers", { ifAvailable: true }, (mine) => (mine ? work() : undefined));
}
