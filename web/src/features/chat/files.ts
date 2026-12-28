// The files of a question: what may go, and how it gets to the service. Who holds them: features/talk/sent.
import { apiFetch } from "../../api/auth";
import { problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { pictureMime } from "./picture";

export type Receipt = components["schemas"]["ChatAttachment"];
type Upload = components["schemas"]["ChatUpload"];
export type Chip = Receipt & {
  blob?: File;
  /** It is being looked at: whether it may go is not known yet. */
  checking?: boolean;
  /** The id the service gave it. A picture is used up by each attempt, so it gets a new one. */
  uploaded?: string;
  problem?: string;
  pasted?: boolean;
};

const MB = 1024 * 1024;
const MAX = 5;
const PICTURES = 7_000_000;
const TARGET = PICTURES / MAX;
const path = "/api/v1/chat/files";

async function pictureType(file: File) {
  const head = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String.fromCharCode(...new Uint8Array(reader.result as ArrayBuffer)));
    reader.onerror = reject;
    reader.readAsArrayBuffer(file.slice(0, 12));
  });
  return pictureMime(head);
}

async function shrink(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const edge = Math.max(bitmap.width, bitmap.height);
    if (edge <= 2576 && file.size <= TARGET) return file;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return file;
    let length = Math.min(edge, 2576);
    let quality = 90;
    while (true) {
      canvas.width = Math.max(1, Math.round((bitmap.width * length) / edge));
      canvas.height = Math.max(1, Math.round((bitmap.height * length) / edge));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", quality / 100));
      if (!blob) return file;
      if (blob.size <= TARGET || length <= 1) return new File([blob], "picture", { type: blob.type });
      if (length > 1568) length = Math.max(1568, Math.floor(length * 0.8));
      else if (quality > 30) quality -= 10;
      else length = Math.floor(length * 0.8);
    }
  } finally {
    bitmap.close();
  }
}

export async function prepare(file: File, pasted: boolean): Promise<Partial<Chip>> {
  const type = await pictureType(file);
  if (file.size > 20 * MB) {
    return { kind: type ? "image" : "text", pasted: pasted && !!type, problem: "too_large" };
  }
  if (!type) return {};
  const blob = typeof createImageBitmap === "function" ? await shrink(file) : file;
  return {
    blob,
    kind: "image",
    type: blob === file ? type : blob.type,
    size: blob.size,
    pasted,
    problem: blob.size > 5 * MB ? "too_large" : undefined,
  };
}

export async function upload(file: File, name: string) {
  const body = new FormData();
  body.append("file", file, name);
  const response = await apiFetch(path, { method: "POST", body });
  if (!response.ok) throw await problemFromResponse(response);
  return (await response.json()) as Upload;
}

export function discard(ids: readonly string[]) {
  for (const id of ids) void apiFetch(`${path}/${id}`, { method: "DELETE" }).catch(() => undefined);
}

/** Refusals that speak of a file, not of the question. */
export const FILE_ERRORS = new Set([
  "too_large",
  "pictures_too_large",
  "unsupported_file",
  "private_only",
  "no_text",
  "file_gone",
  "page_too_long",
  "file_input_limit",
  "file_no_images",
  "too_many_files",
]);

/** The files of one question, each with the reason it cannot go. Those without one go; the others stay behind. */
export function checked(chips: readonly Chip[], pictures: boolean): Chip[] {
  let count = 0;
  let bytes = 0;
  return chips.map((chip) => {
    if (chip.problem) return chip;
    if (chip.kind === "image" && !pictures && !chip.checking) return { ...chip, problem: "file_no_images" };
    if (count >= MAX) return { ...chip, problem: "too_many_files" };
    if (chip.kind === "image" && !chip.checking) {
      if (bytes + (chip.size ?? 0) > PICTURES) return { ...chip, problem: "pictures_too_large" };
      bytes += chip.size ?? 0;
    }
    count++;
    return chip;
  });
}
