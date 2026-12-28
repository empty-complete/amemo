import { useLayoutEffect, useMemo, useState } from "react";
import { apiFetch, auth } from "../../api/auth";
import { ApiError, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { pictureMime } from "./picture";

export type Receipt = components["schemas"]["ChatAttachment"];
type Upload = components["schemas"]["ChatUpload"];
export type Chip = Receipt & {
  blob?: File;
  checking?: boolean;
  uploaded?: string;
  attempted?: string;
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

async function prepare(file: File, pasted: boolean): Promise<Partial<Chip>> {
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

async function upload(file: File, name: string) {
  const body = new FormData();
  body.append("file", file, name);
  const response = await apiFetch(path, { method: "POST", body });
  if (!response.ok) throw await problemFromResponse(response);
  return (await response.json()) as Upload;
}

function discard(ids: string[]) {
  for (const id of ids) void apiFetch(`${path}/${id}`, { method: "DELETE" }).catch(() => undefined);
}

const errors = new Set([
  "too_large",
  "pictures_too_large",
  "unsupported_file",
  "private_only",
  "no_text",
  "file_gone",
  "page_too_long",
  "file_input_limit",
  "file_no_images",
  "file_scoped",
  "too_many_files",
]);

export function refusal(chip: Chip, scoped: boolean, pictures: boolean, command: boolean) {
  if (chip.problem) return chip.problem;
  if (command) return "question";
  if (chip.kind !== "image") return;
  if (scoped) return "file_scoped";
  if (!pictures) return "file_no_images";
}

type Pending = { text: string; chips: Chip[]; uploading: number };
type Request = (ids: string[], repeated?: boolean) => Promise<unknown>;

/** Bytes belong only to this mounted talk. Query keys, mutation variables and the draft store get none. */
export function useAttachments(pictures: boolean, room = "") {
  const [chips, set] = useState<Chip[]>([]);
  const [pending, setPending] = useState<Pending>();
  const session = useMemo(
    () => ({
      room,
      live: true,
      sending: false,
      previews: new Map<string, Chip>(),
      retries: new Set<string>(),
      last: [] as Chip[],
      batch: [] as string[],
      client: undefined as { fingerprint: string; id: string } | undefined,
    }),
    [room],
  );
  useLayoutEffect(() => {
    session.live = true;
    set([]);
    setPending(undefined);
    const identity = auth.generation();
    return () => {
      session.live = false;
      session.previews.clear();
      if (identity === auth.generation()) discard([...session.retries]);
      session.retries.clear();
      session.last = [];
    };
  }, [session]);

  function add(files: File[], pasted = false) {
    if (session.sending) return;
    const incoming = files.map((blob): Chip => ({
      blob,
      name: blob.name,
      pasted: pasted && blob.type.startsWith("image/"),
      size: blob.size,
      id: crypto.randomUUID(),
      kind: "text",
      checking: true,
    }));
    set((old) => [...old, ...incoming]);
    for (const item of incoming) {
      if (!item.blob) continue;
      const finish = (patch: Partial<Chip>) =>
        set((all) => all.map((c) => (c.id === item.id ? { ...c, ...patch, checking: false } : c)));
      void prepare(item.blob, pasted).then(finish, () => finish({ problem: "unsupported_file" }));
    }
  }

  function checked(batch: Chip[]) {
    let bytes = 0;
    return batch.map((chip, i) => {
      if (i >= MAX) return { ...chip, problem: "too_many_files" };
      if (chip.kind === "image" && !chip.checking && !chip.problem) {
        bytes += chip.size ?? 0;
        if (bytes > PICTURES) return { ...chip, problem: "pictures_too_large" };
      }
      return chip;
    });
  }

  function show(files?: Receipt[]): Chip[] | undefined {
    return files?.map((file) => session.previews.get(file.id) ?? file);
  }

  function clientKey(question: unknown[], saved?: string) {
    // Chip ids survive re-uploading a picture. Upload ids belong to one attempt only.
    const fingerprint = JSON.stringify([question, session.batch]);
    if (saved || session.client?.fingerprint !== fingerprint) {
      session.client = { fingerprint, id: saved ?? crypto.randomUUID() };
    }
    return session.client.id;
  }

  function received(ids: string[], files?: Receipt[]) {
    // A replay of an answer lost on the way back carries the original picture ids.
    files?.forEach((file, i) => {
      const id = ids[i];
      if (!id || id === file.id || file.kind !== "image") return;
      const preview = session.previews.get(id);
      if (preview) session.previews.set(file.id, { ...preview, id: file.id });
      session.previews.delete(id);
    });
  }

  async function send(text: string, scoped: boolean, request: Request, repeat?: Chip[]) {
    if (session.sending) return;
    const selected = repeat ?? chips;
    const implicit = !repeat && !selected.length && !scoped && pictures;
    const chosen = checked(implicit ? session.last : selected);
    const repeated = implicit || chosen.every((chip) => chip.repeated);
    if (!chosen.length) return request([]).catch(() => undefined);
    if (chosen.some((c) => c.checking || refusal(c, scoped, pictures, false)) || chosen.length > MAX) return;
    session.batch = chosen.map((chip) => chip.id);
    session.sending = true;
    const identity = auth.generation();
    if (!repeat) set([]);
    const recovered = new Set<number>();
    async function attempt(batch: Chip[]): Promise<void> {
      const staged: string[] = [];
      const ids: string[] = [];
      let posting = false;
      let index = 0;
      try {
        for (const chip of batch) {
          setPending({ text, chips: batch, uploading: index });
          if (chip.uploaded) {
            ids.push(chip.uploaded);
          } else if (chip.blob) {
            const meta = await upload(chip.blob, chip.pasted ? "picture" : chip.blob.name);
            staged.push(meta.id);
            if (!session.live || identity !== auth.generation()) {
              if (identity === auth.generation()) discard(staged);
              return;
            }
            if (meta.kind === "image" && (scoped || !pictures)) {
              throw new ApiError(422, "", "", scoped ? "file_scoped" : "file_no_images");
            }
            if (meta.kind === "image") {
              session.previews.set(meta.id, { ...chip, id: meta.id, repeated });
            }
            ids.push(meta.id);
          } else {
            ids.push(chip.id);
          }
          index++;
        }
        setPending({ text, chips: batch, uploading: -1 });
        posting = true;
        if (repeated) await request(ids, true);
        else await request(ids);
        session.client = undefined;
        for (const id of ids) session.retries.delete(id);
        const images = batch.filter((c) => c.kind === "image");
        if (session.live && images.length) session.last = images;
      } catch (error) {
        const code = error instanceof ApiError ? error.code : undefined;
        const reason = code && errors.has(code) ? code : posting ? undefined : "upload_failed";
        const missing = error instanceof ApiError && code === "file_gone" ? error.extra.file_id : null;
        const gone = typeof missing === "string" ? ids.indexOf(missing) : -1;
        for (const id of staged) session.previews.delete(id);
        if (!session.live && identity === auth.generation()) discard(staged);
        if (!session.live || identity !== auth.generation()) return;
        if (posting && !recovered.has(gone) && batch[gone]?.blob) {
          // A refusal consumes pictures. Restage them and each expired text at most once.
          recovered.add(gone);
          const again = batch.map((chip, i) => {
            const id = ids[i];
            if (chip.kind === "image" || !id) return chip;
            if (i === gone) {
              session.retries.delete(id);
              return { ...chip, uploaded: undefined };
            }
            session.retries.add(id);
            return { ...chip, uploaded: id };
          });
          discard(staged.filter((id) => !session.retries.has(id)));
          return attempt(again);
        }
        if (!repeat) {
          const image =
            reason === "file_scoped" || reason === "file_no_images" || reason === "pictures_too_large";
          const failed = image
            ? batch.findIndex((c) => c.kind === "image")
            : gone >= 0
              ? gone
              : Math.min(index, batch.length - 1);
          set(
            batch.map((c, i) => {
              if (reason && i === failed) return { ...c, problem: reason, uploaded: undefined };
              // A text request may already have reached the service. Replay the same ids and client key.
              const id = ids[i];
              if (!id || !posting || reason) return c;
              if (c.kind === "image") return { ...c, attempted: id, repeated };
              session.retries.add(id);
              return { ...c, uploaded: id, attempted: id };
            }),
          );
        }
        discard(staged.filter((id) => !session.retries.has(id)));
      }
    }
    try {
      await attempt(chosen);
    } finally {
      session.sending = false;
      if (session.live) setPending(undefined);
    }
  }

  return {
    isCurrent: () => session.live,
    clientKey,
    received,
    chips: checked(chips),
    pictures,
    pending,
    add,
    send,
    show,
    remove: (id: string) => {
      session.last = session.last.filter((c) => c.id !== id);
      const uploaded = chips.find((c) => c.id === id)?.uploaded;
      if (uploaded && session.retries.delete(uploaded)) discard([uploaded]);
      set((all) => all.filter((c) => c.id !== id));
    },
  };
}

export type ChatFiles = ReturnType<typeof useAttachments>;
