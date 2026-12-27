import { isDocument } from "../documents/documentTypes";

/** File bytes stay in IndexedDB until this draft is explicitly sent. Its small manifest lives with the text. */
export interface CaptureFile {
  id: string;
  name: string;
  type: string;
  size: number;
  role: "attachment" | "source";
  page?: string;
  quote?: string;
  uploaded?: { object: string; object_version: number; digest: string };
}

const STORE = "files";

async function fileTransaction<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("amemo.capture.files", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    const transaction = db.transaction(STORE, mode);
    const request = action(transaction.objectStore(STORE));
    // A successful put request can still be rolled back, for instance when the disk is full.
    return await new Promise<T | undefined>((resolve, reject) => {
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("File storage transaction aborted"));
    });
  } finally {
    db.close();
  }
}

/** A document is a source from the start, any other file belongs to the note (literature 6.9). */
export async function stageCaptureFile(
  draftId: string,
  file: File,
  role: CaptureFile["role"] = isDocument(file.name) ? "source" : "attachment",
): Promise<CaptureFile> {
  const id = crypto.randomUUID();
  await fileTransaction("readwrite", (store) => store.add(file, [draftId, id]));
  return { id, name: file.name, size: file.size, type: file.type, role };
}

export async function readCaptureFile(draftId: string, entry: CaptureFile): Promise<File> {
  const blob: unknown = await fileTransaction("readonly", (store) => store.get([draftId, entry.id]));
  if (!(blob instanceof Blob)) throw new Error("Missing file in this draft");
  return blob instanceof File ? blob : new File([blob], entry.name, { type: entry.type });
}

export async function dropCaptureFile(draftId: string, entryId: string): Promise<void> {
  await fileTransaction("readwrite", (store) => store.delete([draftId, entryId]));
}

export async function clearCaptureFiles(draftId: string, entries: readonly CaptureFile[]): Promise<void> {
  if (!entries.length) return;
  await fileTransaction("readwrite", (store) => {
    for (const entry of entries) store.delete([draftId, entry.id]);
    return undefined;
  });
}
