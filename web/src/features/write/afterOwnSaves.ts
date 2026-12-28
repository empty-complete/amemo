// One's own save of a record may still wait for its time to undo, or for an answer. What the app writes past the queue
// (a card, a proposal taken, another version, a kind) would go over the revision before it: the waiting save would then
// be refused as if another person had changed the record. So the waiting one goes first, as with the pencil.
import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { LocalError } from "../../api/errors";
import { q } from "../../api/queries";
import { i18n } from "../../app/i18n";
import { landing, landSaves } from "./submitQueue";
import "../live/i18n/load";

/** The record as the service has it now. A reading already begun goes first: without a network it is paused, and the
 * service may be on this computer. The pages that show the record have it by then: a typed text that goes after this
 * answer leaves no old one behind it for a moment. */
export async function readRecord(qc: QueryClient, ref: string) {
  const record = q.record(ref);
  await qc.cancelQueries({ queryKey: record.queryKey, exact: true });
  const now = await qc.fetchQuery({ ...record, staleTime: 0, retry: false, networkMode: "always" });
  await new Promise<void>((told) => notifyManager.schedule(told));
  return now;
}

/** Sends the text of a record that lies in this browser and has no packet: nobody answered it, or it is typed on a tab
 * behind this one (Sessions.tsx). One that waits for the person stays: the other deed goes past it. */
let sendWaiting: (id: string) => void = () => {};
export function landWaitingWith(send: (id: string) => void) {
  sendWaiting = send;
  return () => {
    sendWaiting = () => {};
  };
}

/** Sends what waits for this record; true when something did: the screen shows the record as it was before it. A
 * refused one throws: its text is not in the record, and nothing is written past it. */
export async function landOwnSaves(ref: string): Promise<boolean> {
  const id = ref.replace(/^(atm|ent):/, "");
  sendWaiting(id);
  if (!landing(id)) return false;
  if ((await landSaves(id)).refused) throw new LocalError(i18n.t("live.not_saved"));
  return true;
}

/** One's own saves first, then the record to write over. */
export async function afterOwnSaves(qc: QueryClient, ref: string) {
  await landOwnSaves(ref);
  return readRecord(qc, ref);
}
