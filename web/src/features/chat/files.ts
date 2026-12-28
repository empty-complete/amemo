import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { apiFetch, auth } from "../../api/auth";
import { ApiError, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { tellOnItsWay } from "./context";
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

type Failure = { text: string; scoped: boolean; error: unknown; repeat?: Chip[]; ids: string[] };
type State = { chips: Chip[]; pending?: Pending; failure?: Failure; assigned?: string };

// Only a sent question may outlive its panel. Never put bytes into the query cache or saved drafts.
const deliveries = new Map<string, Delivery>();

class Delivery {
  state: State = { chips: [] };
  batch: string[] = [];
  client?: { fingerprint: string; id: string };
  retries = new Set<string>();
  listeners = new Set<() => void>();
  identity = auth.generation();
  constructor(public key?: string) {}

  bind(key: string) {
    if (this.key && deliveries.get(this.key) === this) {
      deliveries.delete(this.key);
      deliveries.set(key, this);
    }
    this.key = key;
  }

  snapshot = () => this.state;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  release() {
    if (this.key && deliveries.get(this.key) === this) deliveries.delete(this.key);
    if (this.identity === auth.generation()) discard([...this.retries]);
    this.retries.clear();
    this.client = undefined;
  }
}

export const deliveryPending = (key: string) => !!deliveries.get(key)?.state.pending;
// while its files are still going up, the question itself has not been sent
tellOnItsWay((key, text) => {
  const sent = deliveries.get(key)?.state.pending;
  return sent?.uploading === -1 && sent.text === text;
});

export function forgetDelivery(key: string) {
  const delivery = deliveries.get(key);
  if (!delivery) return;
  delivery.release();
  delivery.update({ chips: [], failure: undefined });
}

auth.subscribe(() => {
  for (const [key, delivery] of deliveries) {
    if (delivery.identity !== auth.generation()) forgetDelivery(key);
  }
});

export function useAttachments(pictures: boolean, room = "", key?: string) {
  const session = useMemo(
    () => ({
      room,
      live: true,
      previews: new Map<string, Chip>(),
      last: [] as Chip[],
      delivery: undefined as Delivery | undefined,
    }),
    [room],
  );
  session.delivery ??= (key && deliveries.get(key)) || new Delivery(key);
  const delivery = session.delivery;
  const { chips, pending, failure, assigned } = useSyncExternalStore(delivery.subscribe, delivery.snapshot);
  useLayoutEffect(() => {
    if (key && delivery.key !== key) delivery.bind(key);
  }, [delivery, key]);
  useLayoutEffect(() => {
    session.live = true;
    return () => {
      session.live = false;
      session.previews.clear();
      session.last = [];
    };
  }, [session]);
  useLayoutEffect(() => {
    return () => {
      // Unsent additions stay in the mounted composer only.
      delivery.update({ chips: delivery.state.chips.filter((c) => delivery.batch.includes(c.id)) });
      if (!delivery.key) delivery.release();
    };
  }, [delivery]);

  function add(files: File[], pasted = false) {
    if (delivery.state.pending || delivery.identity !== auth.generation()) return;
    const incoming = files.map(
      (blob): Chip => ({
        blob,
        name: blob.name,
        pasted: pasted && blob.type.startsWith("image/"),
        size: blob.size,
        id: crypto.randomUUID(),
        kind: "text",
        checking: true,
      }),
    );
    delivery.update({ chips: [...delivery.state.chips, ...incoming] });
    for (const item of incoming) {
      if (!item.blob) continue;
      const finish = (patch: Partial<Chip>) => {
        const ready = { ...item, ...patch, checking: false };
        delivery.update({ chips: delivery.state.chips.map((c) => (c.id === item.id ? ready : c)) });
      };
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
    const fingerprint = JSON.stringify([question, delivery.batch]);
    if (saved || delivery.client?.fingerprint !== fingerprint) {
      delivery.client = { fingerprint, id: saved || crypto.randomUUID() };
    }
    return delivery.client.id;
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

  // The first answer assigns a thread even if the panel was reopened while it was pending.
  async function sendText(text: string, request: Request) {
    if (delivery.state.pending || delivery.identity !== auth.generation()) return false;
    if (delivery.state.failure?.repeat) {
      delivery.release();
      delivery.update({ failure: undefined });
    }
    if (delivery.key) deliveries.set(delivery.key, delivery);
    delivery.update({ pending: { text, chips: [], uploading: -1 } });
    try {
      return await request([]);
    } finally {
      if (!delivery.state.failure) delivery.release();
      delivery.update({ pending: undefined });
    }
  }

  async function send(text: string, scoped: boolean, request: Request, repeat?: Chip[]) {
    if (delivery.state.pending || delivery.identity !== auth.generation()) return;
    const selected = repeat ?? delivery.state.chips;
    const implicit = !repeat && !selected.length && !scoped && pictures;
    const chosen = checked(implicit ? session.last : selected);
    if (!chosen.length) return sendText(text, request).catch(() => undefined);
    const repeated = implicit || chosen.every((chip) => chip.repeated);
    if (chosen.some((c) => c.checking || refusal(c, scoped, pictures, false)) || chosen.length > MAX) return;
    delivery.batch = chosen.map((chip) => chip.id);
    if (delivery.key) deliveries.set(delivery.key, delivery);
    const identity = delivery.identity;
    delivery.update({ chips: repeat ? delivery.state.chips : [], failure: undefined });
    const recovered = new Set<number>();
    async function attempt(batch: Chip[]): Promise<void> {
      const staged: string[] = [];
      const ids: string[] = [];
      let posting = false;
      let index = 0;
      try {
        for (const chip of batch) {
          delivery.update({ pending: { text, chips: batch, uploading: index } });
          if (chip.uploaded) {
            ids.push(chip.uploaded);
          } else if (chip.blob) {
            const meta = await upload(chip.blob, chip.pasted ? "picture" : chip.blob.name);
            staged.push(meta.id);
            if (identity !== auth.generation()) return;
            if (meta.kind === "image" && (scoped || !pictures)) {
              throw new ApiError(422, "", "", scoped ? "file_scoped" : "file_no_images");
            }
            if (session.live && meta.kind === "image") {
              session.previews.set(meta.id, { ...chip, id: meta.id, repeated });
            }
            ids.push(meta.id);
          } else {
            ids.push(chip.id);
          }
          index++;
        }
        delivery.update({ pending: { text, chips: batch, uploading: -1 } });
        posting = true;
        if (repeated) await request(ids, true);
        else await request(ids);
        for (const id of ids) delivery.retries.delete(id);
        delivery.release();
        const images = batch.filter((c) => c.kind === "image");
        if (session.live && images.length) session.last = images;
      } catch (error) {
        const code = error instanceof ApiError ? error.code : undefined;
        const reason = code && errors.has(code) ? code : posting ? undefined : "upload_failed";
        const missing = error instanceof ApiError && code === "file_gone" ? error.extra.file_id : null;
        const gone = typeof missing === "string" ? ids.indexOf(missing) : -1;
        for (const id of staged) session.previews.delete(id);
        if (identity !== auth.generation()) return;
        if (posting && !recovered.has(gone) && batch[gone]?.blob) {
          // A refusal consumes pictures. Restage them and each expired text at most once.
          recovered.add(gone);
          const again = batch.map((chip, i) => {
            const id = ids[i];
            if (chip.kind === "image" || !id) return chip;
            if (i === gone) {
              delivery.retries.delete(id);
              return { ...chip, uploaded: undefined };
            }
            delivery.retries.add(id);
            return { ...chip, uploaded: id };
          });
          discard(staged.filter((id) => !delivery.retries.has(id)));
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
          delivery.update({
            chips: batch.map((c, i) => {
              if (reason && i === failed) return { ...c, problem: reason, uploaded: undefined };
              // A text request may already have reached the service. Replay the same ids and client key.
              const id = ids[i];
              if (!id || !posting || reason) return c;
              if (c.kind === "image") return { ...c, attempted: id, repeated };
              delivery.retries.add(id);
              return { ...c, uploaded: id, attempted: id };
            }),
          });
        }
        if (posting || repeat) delivery.update({ failure: { text, scoped, error, repeat, ids } });
        discard(staged.filter((id) => !delivery.retries.has(id)));
      }
    }
    try {
      await attempt(chosen);
    } finally {
      delivery.update({ pending: undefined });
    }
  }

  return {
    assigned,
    assign: (id: string) => delivery.update({ assigned: id }),
    clientKey,
    received,
    failure,
    failedKey: delivery.client?.id,
    bind: (target: string) => delivery.bind(target),
    retry: async (request: Request) => {
      const failed = delivery.state.failure;
      if (!failed || delivery.identity !== auth.generation()) return false;
      const batch = failed.repeat ?? delivery.state.chips;
      if (batch.length !== delivery.batch.length || batch.some((c, i) => c.id !== delivery.batch[i])) {
        return false;
      }
      await send(failed.text, failed.scoped, request, failed.repeat);
      return true;
    },
    chips: checked(chips),
    pictures,
    pending,
    add,
    send,
    sendText,
    show,
    remove: (id: string) => {
      session.last = session.last.filter((c) => c.id !== id);
      const uploaded = chips.find((c) => c.id === id)?.uploaded;
      if (uploaded && delivery.retries.delete(uploaded)) discard([uploaded]);
      const remaining = delivery.state.chips.filter((c) => c.id !== id);
      if (!delivery.state.failure?.repeat && !remaining.some((c) => delivery.batch.includes(c.id))) {
        delivery.release();
        delivery.update({ failure: undefined });
      }
      delivery.update({ chips: remaining });
    },
  };
}

export type ChatFiles = ReturnType<typeof useAttachments>;
