// Bytes without a path (lit-8): a file dropped on the window or chosen in the browser goes to POST /documents/add as
// application/octet-stream. The service looks for it on the disk, or holds the bytes until a place is known.
import { apiFetch } from "../../api/auth";
import { problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";

export type Added = components["schemas"]["DocumentAdded"];

export async function addBytes(file: File, source: "drop" | "picker" | "capture"): Promise<Added> {
  const query = new URLSearchParams({ name: file.name, source });
  const response = await apiFetch(`${location.origin}/api/v1/documents/add?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  if (!response.ok) throw await problemFromResponse(response);
  return response.json();
}
