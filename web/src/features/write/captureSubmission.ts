import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { CaptureFile } from "./captureFileStore";
import { pastedField } from "./pasted";
import { deliveryKey } from "./quickDrafts";
import { uploadObject } from "./uploadObject";

export const pdfSource = (file: CaptureFile) =>
  file.role === "source" && (file.type === "application/pdf" || /\.pdf$/iu.test(file.name));

/** A PDF is cited by a page and a quote. While no quote is typed, the note takes it as a file: saving a thought with a
 * PDF does not wait for a quote. */
const cited = (file: CaptureFile) => file.role === "source" && (!pdfSource(file) || !!file.quote?.trim());

export const completeSource = (file: CaptureFile) =>
  !pdfSource(file) ||
  !cited(file) ||
  (/^[1-9]\d*$/u.test(file.page ?? "1") && Array.from(file.quote?.trim() ?? "").length >= 15);

export async function uploadCaptureFile(file: File, entry: CaptureFile, checkSession: () => void) {
  checkSession();
  let obj: Awaited<ReturnType<typeof uploadObject>>;
  try {
    obj = await uploadObject(file);
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "object_path_taken") throw error;
    checkSession();
    obj = await uploadObject(file, `Загрузки/${entry.id}/${entry.name.split(/[\\/]/u).at(-1)}`);
  }
  const version = obj.versions.find((candidate) => candidate.n === obj.uploaded_version);
  if (!version?.digest || !version.n) throw new Error("Missing file version");
  return {
    object: obj.id.startsWith("obj:") ? obj.id : `obj:${obj.id}`,
    object_version: version.n,
    digest: version.digest,
  };
}

/** The composer's own phase durations, ms; the service logs them with a slow submit (amemo/service/timing.py). */
export type CapturePhases = { device: number; session: number };
const PHASES_HEADER = "x-amemo-client-phases";

/** A link of the capture batch: from the new note (@n0) to a record named in the text. */
export type CaptureLink = { rel: string; src: string; dst: string };

function submitAtom(
  payload: Record<string, unknown>,
  key: string,
  recordId?: string,
  headers?: Record<string, string>,
  links: CaptureLink[] = [],
  crystal?: string | null,
  pasted?: { pasted?: number[][] },
) {
  const proposal = {
    target: "atom" as const,
    payload: payload as never,
    ...(recordId ? { record_id: recordId, base_revision: 1 } : {}),
  };
  return api
    .POST("/submit", {
      body: { proposals: [proposal], links, client_key: key, ...pasted, ...(crystal ? { crystal } : {}) },
      headers,
    })
    .then(data);
}

export async function submitCapture(
  id: string,
  text: string,
  plain: Record<string, unknown>,
  files: CaptureFile[],
  checkSession: () => void,
  phases?: CapturePhases,
  links: CaptureLink[] = [],
  /** The chosen crystal of the new note; null — the main one. */
  crystal?: string | null,
  /** The pieces of the text that were pasted, not typed (pasted.ts). */
  pieces?: string[],
) {
  const sources = files.filter(cited).map((file) => ({
    ...file.uploaded,
    selectors: pdfSource(file) ? [{ type: "page", value: file.page ?? "1" }] : [],
    ...(file.quote?.trim() ? { quote: file.quote.trim() } : {}),
  }));
  const attachments = files
    .filter((file) => !cited(file))
    .map((file) => ({ ...file.uploaded, name: file.name }));
  const payload = { ...plain };
  if (sources.length) {
    delete payload.basis;
    payload.sources = sources;
  }
  if (attachments.length) payload.attachments = attachments;
  const keyStart = performance.now();
  const key = await deliveryKey(id, text, text.trim() ? undefined : files);
  const ms = (n: number) => Math.max(0, Math.round(n));
  const headers = phases && {
    [PHASES_HEADER]: `device=${ms(phases.device)};session=${ms(phases.session)};key=${ms(performance.now() - keyStart)}`,
  };
  const pasted = pastedField(text, pieces);
  checkSession();
  try {
    return await submitAtom(payload, key, undefined, headers, links, crystal, pasted);
  } catch (error) {
    if (!(files.length && text.trim() && error instanceof ApiError && error.code === "client_key_reused"))
      throw error;
    // Startup delivery may already have published the text while the browser was closed. Only
    // attach to the same owner's exact creation receipt, and only over that creation's revision.
    checkSession();
    const previous = await submitAtom(plain, key, undefined, undefined, links, crystal, pasted);
    const record = previous.records[0] as { created?: boolean; record_id?: string } | undefined;
    if (!previous.replayed || !record?.created || !record.record_id) throw error;
    delete payload.ref; // the links came with the creation; the update only adds the files
    const updateKey = await deliveryKey(id, text, files);
    checkSession();
    return submitAtom(payload, updateKey, record.record_id, undefined, [], null, pasted);
  }
}
