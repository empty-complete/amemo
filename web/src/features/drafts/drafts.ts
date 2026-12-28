// Drafts in one place (the library's «Черновики»): the browser's quick-capture drafts of this vault and login, the
// half-typed texts only the device still has, the thoughts the service kept there (held/) after a delivery it could
// not finish, and the texts of records that wait (waiting.ts). The draft being typed in a capture field stays out: it
// is kept automatically and shown only where it is typed.
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { auth } from "../../api/auth";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { newNoteFolder } from "../../app/shell/folderTree";
import { langOf, pickText, textLang } from "../../ui/lang";
import { clearCaptureFiles } from "../write/captureFileStore";
import { submitCapture } from "../write/captureSubmission";
import { authorOf, dropDraft, EDIT, loadDraft, refOf } from "../write/drafts";
import { pastedPieces } from "../write/pasted";
import {
  captureScope,
  continueInHome,
  type DeviceDraft,
  dropHeld,
  dropQuickDraft,
  forgetOnDevice,
  type HeldDraft,
  hadHere,
  homeDraftId,
  inCaptureScope,
  isHeld,
  isOpen,
  newQuickDraft,
  onDraftsChange,
  publicDraftText,
  publicText,
  type QuickDraft,
  readDevice,
  readQuickDrafts,
  storeQuickDraft,
} from "../write/quickDrafts";
import { resolveDraft } from "../write/resolve";
import { notFiled } from "../write/submitQueue";
import { titleOf } from "../write/title";
import { useWaitingTexts, type WaitingText } from "./waiting";

export { captureScope };

/** Why a draft is still a draft, when there is a reason: an i18n key under drafts.reason. */
export type Reason =
  | "unconfirmed"
  | "private"
  | "public_saved"
  | "conflict"
  | "rejected"
  | "changed"
  | "held"
  | "together";

/** An unsaved shared text kept by the own amemo (GET /live/drafts): it continues on the record's page. */
export type SharedDraftRow = { ref: string; crystal: string | null; label: unknown; at: string | null };

export type DraftRow = {
  key: string;
  /** The first line, the first file's name, or null for a private text (the list names it). */
  title: string | null;
  updated: string | null;
  reason: Reason | null;
  /** Opens in the home capture field. */
  canContinue: boolean;
  /** Can be sent from the list: a public text without files. */
  canRemember: boolean;
  /** The generation of the browser draft's copy on the device, as the list read it. */
  copy?: string | null;
} & (
  | { local: QuickDraft; held?: never; shared?: never; typed?: never }
  | { held: HeldDraft; local?: never; shared?: never; typed?: never }
  | { shared: SharedDraftRow; local?: never; held?: never; typed?: never }
  | { typed: WaitingText; local?: never; held?: never; shared?: never }
);

const HELD: Reason[] = ["conflict", "rejected", "changed"];

function localRow(d: QuickDraft, copy?: string | null): DraftRow {
  const published = d.delivery === "published";
  const hidden = !!d.privateRemoved || publicText(d.text) !== d.text;
  const title =
    publicDraftText(d).trim().split("\n")[0]?.slice(0, 120) || (!hidden && d.files?.[0]?.name) || null;
  return {
    // A held thought keeps its tick if a lost reply leaves a local copy for retry.
    key: d.recover ? `held:${d.recover}` : `local:${d.id}`,
    local: d,
    title,
    updated: d.updated ?? null,
    reason: published
      ? "public_saved"
      : hidden
        ? "private"
        : d.delivery === "unconfirmed"
          ? "unconfirmed"
          : d.refused
            ? "rejected"
            : null,
    canContinue: true,
    canRemember: !published && !hidden && !d.files?.length && !!d.text.trim(),
    copy,
  };
}

function heldRow(h: HeldDraft): DraftRow {
  return {
    key: `held:${h.file}`,
    held: h,
    title: h.text.trim().split("\n")[0]?.slice(0, 120) || null,
    updated: h.updated,
    reason: HELD.includes(h.state as Reason) ? (h.state as Reason) : "held",
    canContinue: true,
    canRemember: !!h.text.trim(),
  };
}

const bare = (ref: string) => ref.replace(/^(atm|ent):/, "");

function sharedRow(d: SharedDraftRow, lang: string): DraftRow {
  return {
    key: `shared:${d.ref}`,
    shared: d,
    title: pickText(d.label as never, lang) || null,
    updated: d.at,
    reason: "together",
    canContinue: true,
    canRemember: false,
  };
}

const typedRow = (d: WaitingText): DraftRow => ({
  key: `typed:${d.key}`,
  typed: d,
  title: d.title.slice(0, 120) || null,
  updated: d.at ? new Date(d.at).toISOString() : null,
  reason: null, // its own sentence (WaitingText.says)
  canContinue: true,
  canRemember: false,
});

const byUpdated = (a: DraftRow, b: DraftRow) => (b.updated ?? "").localeCompare(a.updated ?? "");

/** This vault's browser drafts not open in a capture field. */
function readLocal(scope: string): QuickDraft[] {
  const current = homeDraftId(scope);
  try {
    return readQuickDrafts().filter(
      (d) =>
        d.delivery !== "queued" &&
        inCaptureScope(d, scope, true) &&
        !isOpen(d.id) &&
        !(d.id === current && d.delivery !== "published" && !d.refused) &&
        (d.text.length > 0 || !!d.files?.length),
    );
  } catch {
    return [];
  }
}

/** The device writes a text at once, the browser puts its own copy on the disk seconds later: after a crash the words
 * may stand only on the device, or further there than here. Such a text is listed as the browser's draft it was. A copy
 * normally follows the browser's by a moment; more than two seconds and another text mean the browser lost words. A
 * copy written after this page was opened belongs to a window where it is being typed. */
function withDevice(local: QuickDraft[], device: readonly DeviceDraft[], scope: string): QuickDraft[] {
  const drafts = new Map(local.map((d) => [d.id, d]));
  for (const { id, state, text, updated, slot, about, pasted: places } of device) {
    if (state !== "typing" || !text || !updated || Date.parse(updated) > performance.timeOrigin) continue;
    if (isOpen(id) || id === homeDraftId(scope)) continue;
    const here = drafts.get(id);
    const pasted = pastedPieces(text, places);
    if (here) {
      const ahead = Date.parse(updated) - Date.parse(here.updated ?? "");
      if (here.text !== text && ahead > 2000 && !here.files?.length)
        drafts.set(id, { ...here, text, pasted, updated, delivery: undefined, homeScope: undefined });
    } else if (!hadHere(id)) drafts.set(id, { id, text, pasted, about: about ?? null, lang: slot, updated });
  }
  return [...drafts.values()];
}

/** The drafts of this vault and login, newest first; `ready` once the device's answer is known. */
export function useDrafts(lang = "ru") {
  const session = useQuery(q.session());
  const scope = session.data ? captureScope(session.data) : null;
  // the device keeps drafts only for the person of the local service: elsewhere the list is the browser's
  const device = useQuery({
    queryKey: ["drafts"],
    queryFn: readDevice,
    enabled: !!session.data?.agent.startsWith("person:"),
    retry: false,
  });
  // the unsaved shared texts of the own amemo (not on a team server's page)
  const shared = useQuery({
    queryKey: ["drafts", "shared"],
    queryFn: async () => {
      const { data } = await api.GET("/live/drafts");
      return (data?.drafts ?? []) as SharedDraftRow[];
    },
    enabled: !!session.data?.agent.startsWith("person:") && !session.data?.role,
    retry: false,
  });
  const who = session.data;
  const writes = !!who?.can_write && who.agent.startsWith("person:");
  const waiting = useWaitingTexts(who ? authorOf(who) : null, writes);
  const [tick, setTick] = useState(0);
  useEffect(() => onDraftsChange(() => setTick((n) => n + 1)), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick — the browser drafts changed
  const local = useMemo(() => (scope ? readLocal(scope) : []), [scope, tick]);
  const rows = useMemo(() => {
    const recovering = new Set(local.flatMap((d) => (d.recover ? [d.recover] : [])));
    const held = (device.data ?? []).filter((d): d is HeldDraft => isHeld(d) && !recovering.has(d.file));
    // the page of its record has read it already: it is the text that waits there, and one row is enough
    const typed = new Set(waiting.filter((x) => x.key.startsWith(EDIT)).map((x) => bare(refOf(x.key))));
    const left = (shared.data ?? []).filter((d) => d.ref && !typed.has(bare(d.ref)));
    const together = left.map((d) => sharedRow(d, lang));
    const copies = new Map<string, string | null>();
    for (const d of device.data ?? []) if (d.file === `${d.id}.json`) copies.set(d.id, d.updated);
    const own = scope ? withDevice(local, device.data ?? [], scope) : [];
    const mine = own.map((d) => localRow(d, copies.get(d.id)));
    return [...mine, ...held.map(heldRow), ...together, ...waiting.map(typedRow)].sort(byUpdated);
  }, [local, device.data, shared.data, lang, scope, waiting]);
  return { rows, scope, ready: !!session.data && !device.isPending };
}

/** The draft as a browser draft of this scope: a held thought goes again under a new ID (its own key is taken). */
function asLocal(row: DraftRow, scope: string, lang: string): QuickDraft {
  if (row.local) return { ...row.local, homeScope: row.local.homeScope ?? scope };
  return {
    ...newQuickDraft(null, langOf(lang)),
    text: row.held?.text ?? "",
    pasted: row.held && pastedPieces(row.held.text, row.held.pasted),
    recover: row.held?.file,
    homeScope: scope,
  };
}

/** Open the draft in the home capture field. */
export function continueDraft(row: DraftRow, scope: string, lang: string) {
  const d = asLocal(row, scope, lang);
  if (!row.local?.homeScope) storeQuickDraft(d);
  continueInHome(d.id, scope, row.copy);
}

/** Forget the copy of this draft on the device, the generation that stands there now: a list read earlier may not
 * know it, and a copy left behind would bring the draft back. */
async function forgetDeviceCopy(id: string) {
  try {
    const copy = (await readDevice()).find((d) => d.file === `${id}.json`);
    if (copy?.updated) await forgetOnDevice(id, copy.updated);
  } catch {
    // the service is away: the copy stays a draft
  }
}

/** Delete for good: the browser copy, its files, its device copy and the held thought it recovers. */
export async function deleteDraft(row: DraftRow, qc: QueryClient) {
  // a text left in the room of a shared one has a copy with the own amemo too
  const room = row.typed && loadDraft(row.typed.key)?.session?.room;
  if (row.typed) dropDraft(row.typed.key);
  if (row.typed && !room) return;
  const shared = row.typed ? refOf(row.typed.key) : row.shared?.ref;
  if (shared) {
    await api.DELETE("/live/drafts/{ref}", { params: { path: { ref: shared } } });
  } else if (row.held) {
    await dropHeld(row.held.file);
  } else if (row.local) {
    const d = row.local;
    dropQuickDraft(d.id);
    if (d.files?.length) void clearCaptureFiles(d.id, d.files).catch(() => {});
    await forgetDeviceCopy(d.id);
    if (d.recover) await dropHeld(d.recover).catch(() => {});
  }
  await qc.invalidateQueries({ queryKey: ["drafts"] });
}

/** Send the draft now as the capture field does: the same note, the same key, the same crystal rule. */
export async function rememberDraft(
  row: DraftRow,
  ctx: {
    scope: string;
    lang: string;
    markKind: string;
    epoch: number;
    crystal: string | null;
    qc: QueryClient;
  },
) {
  const { qc } = ctx;
  const before = asLocal(row, ctx.scope, ctx.lang);
  const checkSession = () => {
    if (ctx.epoch !== auth.generation()) throw new ApiError(403, "session changed");
  };
  checkSession();
  const body = before.text;
  const slot = textLang(body, before.lang ?? ctx.lang);
  const label = { [slot]: titleOf(body.trim()) };
  // the page's context first, then the records named with @; #tags; +[[links]] as see_also from the new note
  const found = await resolveDraft(before, ctx.markKind, qc);
  const about = [...new Set([before.about, ...found.about].filter((ref): ref is string => !!ref))];
  const links = found.links.map((dst) => ({ rel: "see_also", src: "@n0", dst }));
  const payload = {
    ref: "@n0",
    kind: "note",
    basis: "author",
    label,
    summary_plain: label,
    body: { [slot]: body },
    ...(about.length ? { about } : {}),
    ...(found.tags.length ? { tags: found.tags } : {}),
  };
  const folder = newNoteFolder();
  await qc.fetchQuery(q.session());
  checkSession();
  const sending: QuickDraft = { ...before, delivery: "unconfirmed" };
  storeQuickDraft(sending);
  try {
    const result = await submitCapture(
      sending.id,
      body,
      payload,
      [],
      checkSession,
      undefined,
      links,
      ctx.crystal,
      sending.pasted,
    );
    const made = (result.records[0] as { ref?: string } | undefined)?.ref;
    if (!made) throw new Error("Missing record in the submission response");
    dropQuickDraft(sending.id);
    await forgetDeviceCopy(sending.id);
    if (sending.recover) await dropHeld(sending.recover).catch(() => {});
    if (folder)
      await api.POST("/records/move", { body: { refs: [made], folder, create: false } }).catch(notFiled);
    void qc.invalidateQueries();
    return made;
  } catch (error) {
    // a refusal resolves nothing: the draft is as it was; a lost answer stays "not confirmed" (the retry is safe)
    // a held thought stays where it was until it is sent
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      if (row.local) storeQuickDraft(before);
      else dropQuickDraft(sending.id);
    }
    throw error;
  }
}
