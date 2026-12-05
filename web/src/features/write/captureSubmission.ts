import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { CaptureFile } from "./captureFileStore";
import { deliveryKey } from "./quickDrafts";
import { uploadObject } from "./uploadObject";

export const pdfSource = (file: CaptureFile) =>
  file.role === "source" && (file.type === "application/pdf" || /\.pdf$/iu.test(file.name));

export const completeSource = (file: CaptureFile) =>
  !pdfSource(file) ||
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

function submitAtom(payload: Record<string, unknown>, key: string, recordId?: string) {
  const proposal = {
    target: "atom" as const,
    payload: payload as never,
    ...(recordId ? { record_id: recordId, base_revision: 1 } : {}),
  };
  return api.POST("/submit", { body: { proposals: [proposal], links: [], client_key: key } }).then(data);
}

export async function submitCapture(
  id: string,
  text: string,
  plain: Record<string, unknown>,
  files: CaptureFile[],
  checkSession: () => void,
) {
  const sources = files
    .filter((file) => file.role === "source")
    .map((file) => ({
      ...file.uploaded,
      selectors: pdfSource(file) ? [{ type: "page", value: file.page ?? "1" }] : [],
      ...(file.quote?.trim() ? { quote: file.quote.trim() } : {}),
    }));
  const attachments = files
    .filter((file) => file.role === "attachment")
    .map((file) => ({ ...file.uploaded, name: file.name }));
  const payload = { ...plain };
  if (sources.length) {
    delete payload.basis;
    payload.sources = sources;
  }
  if (attachments.length) payload.attachments = attachments;
  const key = await deliveryKey(id, text, text.trim() ? undefined : files);
  checkSession();
  try {
    return await submitAtom(payload, key);
  } catch (error) {
    if (!(files.length && text.trim() && error instanceof ApiError && error.code === "client_key_reused"))
      throw error;
    // Startup delivery may already have published the text while the browser was closed. Only
    // attach to the same owner's exact creation receipt, and only over that creation's revision.
    checkSession();
    const previous = await submitAtom(plain, key);
    const record = previous.records[0] as { created?: boolean; record_id?: string } | undefined;
    if (!previous.replayed || !record?.created || !record.record_id) throw error;
    delete payload.ref;
    const updateKey = await deliveryKey(id, text, files);
    checkSession();
    return submitAtom(payload, updateKey, record.record_id);
  }
}
