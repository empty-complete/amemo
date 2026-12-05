import { apiFetch } from "../../api/auth";
import { problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";

type UploadedObject = components["schemas"]["ObjectView"] & { uploaded_version?: number };

export async function uploadObject(file: File, path?: string): Promise<UploadedObject> {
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
