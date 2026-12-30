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

export type Dropped = {
  added: number;
  created: string[];
  refused: { name: string; error: unknown }[];
  /** A file was not found on the disk, and a limit stopped the search: not every folder was searched. */
  cut: boolean;
};

/** A new version of an existing document must stay when an addition is undone. */
export function newDocuments(added: Added["added"]) {
  return added.filter((file) => file.created && file.version === 1).map((file) => file.card ?? file.id);
}

/** Many files one after another: a refused file (too large, empty) is named and the next ones still go. */
export async function addAll(files: File[], source: "drop" | "picker"): Promise<Dropped> {
  const out: Dropped = { added: 0, created: [], refused: [], cut: false };
  for (const file of files) {
    try {
      const { added } = await addBytes(file, source);
      out.added += added.length;
      out.created.push(...newDocuments(added));
      if (added.some((a) => a.cut)) out.cut = true;
    } catch (error) {
      out.refused.push({ name: file.name, error });
    }
  }
  return out;
}
