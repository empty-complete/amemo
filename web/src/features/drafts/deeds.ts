// What the rows of «Черновики» do with their texts (FINAL 22). Nothing is asked: what one puts away lies there for a
// week and comes back to its place, and what one deletes comes back by «Отменить». A text typed at that place meanwhile
// is never written over. Those whose time is over go with the sweep of write/Sessions.tsx.
import type { QueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { forgetRoom, type Kept as RoomCopy } from "../live/kept";
import { textOfCopy } from "../record/useKept";
import type { Kept } from "../versions/kept";
import { clearCaptureFiles } from "../write/captureFileStore";
import {
  ASIDE,
  draftMark,
  draftText,
  dropDraft,
  EDIT,
  editKeyOf,
  idOf,
  JOINING,
  keyInUse,
  keysOf,
  LAID_JOINING,
  loadDraft,
  NEW,
  newDraftId,
  refOf,
  saveBeside,
  saveDraft,
  saveText,
  sharedText,
} from "../write/drafts";
import { HAND } from "../write/hands";
import type { LaidAs } from "../write/proposal";
import {
  dropHeld,
  dropQuickDraft,
  type QuickDraft,
  readQuickDrafts,
  storeQuickDraft,
} from "../write/quickDrafts";
import { asideOf, setAside } from "../write/session";
import { wayOf } from "../write/submitQueue";
import { asLocal, type DraftRow, forgetDeviceCopy } from "./drafts";

/** How long a deleted thought still waits for its «Отменить»: longer than the toast stands. */
const UNDO_MS = 5 * 60_000;

export interface Here {
  qc: QueryClient;
  scope: string;
  lang: string;
  /** Who types here (drafts.authorOf). */
  by: string;
  /** An amemo of one's own keeps the copies of shared texts on this computer. */
  service: boolean;
}

/** The place a text was put aside from: its key without the id at the end. */
const placeOf = (key: string) => {
  const of = key.slice(ASIDE.length).replace(/:[^:]+$/, "");
  return of.startsWith(NEW) ? of : EDIT + of;
};

/** A text put aside lies at its place again; the answer is where it lies now. The one typed there since goes aside in
 * its turn (as). One that is typed right now, or on its way, is not touched: both wait then, each in its own row. Two
 * new texts need not give way to each other. */
export function bring(key: string, as: LaidAs = "removed"): string {
  const d = loadDraft(key);
  if (!d?.kept) return key;
  const stays = (kept: LaidAs) => {
    saveDraft(key, { ...d, kept: { as: kept, at: Date.now() } });
    return key;
  };
  if (d.kept.was) return stays(d.kept.was);
  const place = placeOf(key);
  const there = loadDraft(place);
  if (there && place.startsWith(NEW)) {
    const own = saveBeside(place, d);
    dropDraft(key);
    return own;
  }
  if (there) {
    const goes = ["ended", "written", "shared"].includes(there.session?.state ?? "");
    if (goes || keyInUse(place) || wayOf(idOf(place))) return stays("other");
    setAside(place, draftMark(place), as);
  }
  saveDraft(place, { ...d, kept: undefined });
  dropDraft(key);
  return place;
}

const joiningAt = (key: string) => JSON.parse(draftMark(key) ?? "null") as Kept | null;

function layJoining(key: string): string {
  const laid = `${LAID_JOINING}${key.slice(JOINING.length)}:${newDraftId()}`;
  saveText(laid, JSON.stringify({ ...joiningAt(key), away: Date.now() }));
  dropDraft(key);
  return laid;
}

function bringJoining(key: string): string {
  const place = JOINING + key.slice(LAID_JOINING.length).replace(/:[^:]+$/, "");
  const there = joiningAt(place);
  if (there && !there.over) layJoining(place);
  saveText(place, JSON.stringify({ ...joiningAt(key), away: undefined }));
  dropDraft(key);
  return place;
}

/** The thought as it was; one the device keeps itself stands there without this copy. */
function bringThought({ away, ...d }: QuickDraft) {
  if (away?.held) dropQuickDraft(d.id);
  else storeQuickDraft(d);
}

/** «Вернуть». The answer is the key of the row it is in now. */
export function bringBack({ key, local, typed }: DraftRow): string {
  if (local) bringThought(local);
  if (!typed) return key;
  return `typed:${typed.key.startsWith(LAID_JOINING) ? bringJoining(typed.key) : bring(typed.key)}`;
}

/** The text is typed on from here: its page opens in writing. One left in a shared text goes back into its room. */
export function writeOn(key: string) {
  const d = loadDraft(key);
  if (d?.session && !d.session.room)
    saveDraft(key, { ...d, session: { ...d.session, state: "typing", hand: HAND } });
}

const roomCopy = async (ref: string) =>
  data(await api.GET("/live/drafts/{ref}", { params: { path: { ref } } })) as unknown as RoomCopy;

/** A shared text the own amemo keeps goes aside whole, as any typed one. */
async function layShared(ref: string, crystal: string | null, { qc, by }: Here): Promise<string> {
  const copy = await roomCopy(ref);
  const forms = await qc.fetchQuery(q.templates("atom", crystal ?? undefined));
  const key = editKeyOf(ref, by || null);
  const there = loadDraft(key);
  const beside = there?.session?.state === "shared" ? there : null;
  const text = textOfCopy(copy, beside, {
    target: "atom",
    formOf: (kind) => forms.find((x) => x.code === kind),
    typist: (base) => ({ by, crystal, base }),
  });
  const laid = asideOf(key, newDraftId());
  saveDraft(laid, { ...text, kept: { as: "removed", at: Date.now() } });
  try {
    await api.DELETE("/live/drafts/{ref}", { params: { path: { ref } } });
  } catch (e) {
    dropDraft(laid);
    throw e;
  }
  if (beside) dropDraft(key);
  return laid;
}

/** «Убрать». The answer brings it back, and says the key of its row. */
export async function putAway(row: DraftRow, here: Here): Promise<() => string> {
  const { key, typed, shared } = row;
  const { qc } = here;
  if (shared) {
    const laid = await layShared(shared.ref, shared.crystal, here);
    await qc.invalidateQueries({ queryKey: ["drafts"] });
    return () => `typed:${bring(laid)}`;
  }
  if (!typed) {
    const away = { at: Date.now(), ...(row.held ? { held: true as const } : {}) };
    const d = { ...asLocal(row, here.scope, here.lang), away };
    storeQuickDraft(d);
    // the device would send one that was meant to be written
    await forgetDeviceCopy(d.id);
    return () => {
      bringThought(d);
      return key;
    };
  }
  if (typed.key.startsWith(JOINING)) {
    const laid = layJoining(typed.key);
    return () => `typed:${bringJoining(laid)}`;
  }
  const d = loadDraft(typed.key);
  if (d?.kept) {
    // it lay aside already, and stays there
    saveDraft(typed.key, { ...d, kept: { as: "removed", at: Date.now(), was: d.kept.as } });
    return () => `typed:${bring(typed.key)}`;
  }
  const room = d?.session?.room;
  if (room) {
    // the text is whole here: the copy of its room would bring it back
    await forgetRoom(refOf(typed.key), room.id, here.service);
    await qc.invalidateQueries({ queryKey: ["drafts"] });
  }
  const back = setAside(typed.key, draftMark(typed.key), "removed");
  return () => (back ? `typed:${bring(back.key)}` : key);
}

/** «Удалить». The answer puts it back where it lay. */
export function deleteDraft({ local, typed }: DraftRow): () => void {
  if (local) {
    storeQuickDraft({ ...local, away: { ...local.away, at: Date.now(), over: true } });
    return () => void storeQuickDraft(local);
  }
  const key = typed?.key ?? "";
  const was = draftMark(key);
  dropDraft(key);
  return () => {
    if (was !== null) saveText(key, was);
  };
}

/** The words of a row, whole. */
export async function textOf({ local, held, typed, shared }: DraftRow): Promise<string> {
  if (shared) return sharedText(JSON.stringify(await roomCopy(shared.ref))).text;
  if (!typed) return (local ?? held)?.text ?? "";
  if (!typed.versions) return draftText(draftMark(typed.key) ?? "").text;
  const picked = Object.values(joiningAt(typed.key)?.choices ?? {});
  const words = picked.flatMap(({ take, text, mine, other }) => {
    if (take === "text") return [text];
    return [take === "other" ? null : mine, take === "mine" ? null : other];
  });
  const said = words.map((x) => x?.trim()).filter(Boolean);
  return said.join("\n\n");
}

/** What was put away longer ago than week goes for good, and what was deleted with its files. */
export async function sweepDrafts(week: number) {
  const over = (at: number, ms = week) => Date.now() - at > ms;
  for (const key of keysOf(LAID_JOINING)) if (over(joiningAt(key)?.away ?? 0)) dropDraft(key);
  for (const { id, away, files, recover } of readQuickDrafts()) {
    if (!away || !over(away.at, away.over ? UNDO_MS : week)) continue;
    try {
      // while the device has the thought it would stand in the list again
      if (recover) await dropHeld(recover);
    } catch {
      continue;
    }
    dropQuickDraft(id);
    if (files?.length) await clearCaptureFiles(id, files).catch(() => {});
  }
}
