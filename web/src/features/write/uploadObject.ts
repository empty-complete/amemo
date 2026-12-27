import { apiFetch } from "../../api/auth";
import { ApiError, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { addBytes } from "../documents/addBytes";
import { isDocument } from "../documents/documentTypes";

type UploadedObject = components["schemas"]["ObjectView"] & { uploaded_version?: number };

/** A service that takes no file without a path: a cloud server, a shared service behind a token, an older release. */
const noHeldBytes = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === "person_required" ||
    error.code === "unavailable" ||
    [404, 405, 415].includes(error.status));

/** A document is not copied (literature 6.9): amemo finds the file on the disk or holds its bytes until a place is
 * known. null — this service has no such way. */
async function addDocument(file: File): Promise<UploadedObject | null> {
  let added: Awaited<ReturnType<typeof addBytes>>["added"];
  try {
    added = (await addBytes(file, "capture")).added;
  } catch (error) {
    if (noHeldBytes(error)) return null;
    throw error;
  }
  const [got] = added;
  if (!got) throw new Error("Missing the added file");
  const response = await apiFetch(`${location.origin}/api/v1/objects/${got.id}`);
  if (!response.ok) throw await problemFromResponse(response);
  return { ...((await response.json()) as UploadedObject), uploaded_version: got.version };
}

export async function uploadObject(file: File, path?: string): Promise<UploadedObject> {
  const document = isDocument(file.name) ? await addDocument(file) : null;
  if (document) return document;
  const form = new FormData();
  form.append("file", file);
  if (path) form.append("path", path);
  const response = await apiFetch(`${location.origin}/api/v1/objects`, { method: "POST", body: form });
  if (!response.ok) throw await problemFromResponse(response);
  const object: UploadedObject = await response.json();
  if (object.uploaded_version !== undefined) return object;
  // Older services return all versions without distinguishing the matched bytes.
  let version = object.versions.length === 1 ? object.versions[0] : undefined;
  if (!version && object.versions.length) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const digest = `sha256:${Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    version = object.versions.find((candidate) => candidate.digest === digest);
  }
  if (!version) throw new Error("Cannot identify the uploaded file version");
  return { ...object, uploaded_version: version.n };
}
