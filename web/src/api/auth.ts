// Вход в общую службу (AMEMO_TOKENS): API — только по `Authorization: Bearer`, cookie нет. Локальная служба входит
// по cookie сама — токена нет, заголовка нет. Токен по умолчанию живёт до закрытия вкладки (sessionStorage);
// «Запомнить на этом устройстве» — localStorage. Сам токен не попадает ни в адрес, ни в журналы.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { problemFromResponse } from "./errors";
import { ownFetch } from "./renew";

const KEY = "amemo.token";
let token: string | null = read();
let needed = false;
const subs = new Set<() => void>();
const emit = () => {
  for (const s of subs) s();
};

function read(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(KEY) ?? window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

let generation = 0;
let since = 0;

export const auth = {
  token: () => token,
  generation: () => generation,
  /** Когда вход сменился в последний раз: кто вошёл, служба говорит только после этого. */
  since: () => since,
  /** Сохранить токен: на вкладку или, с remember, на этом устройстве. Снимает «нужен вход». */
  set(value: string, remember: boolean) {
    if (token !== (value.trim() || null)) {
      generation++;
      since = Date.now();
    }
    token = value.trim() || null;
    needed = false;
    try {
      window.sessionStorage.removeItem(KEY);
      window.localStorage.removeItem(KEY);
      if (token) (remember ? window.localStorage : window.sessionStorage).setItem(KEY, token);
    } catch {
      // хранилище недоступно (приватное окно): токен живёт в памяти до перезагрузки
    }
    emit();
  },
  /** Выйти: стереть токен отовсюду. */
  clear() {
    auth.set("", false);
  },
  /** Служба ответила 401: показать вход. */
  require() {
    if (needed) return;
    needed = true;
    emit();
  },
  needed: () => needed,
  subscribe(fn: () => void) {
    subs.add(fn);
    return () => subs.delete(fn);
  },
};

/** Заголовки для запросов к API: с токеном — Authorization, без него — ничего (локальная служба, cookie). */
export function authHeaders(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** fetch к API с токеном (если он есть); ответ 401 — показать вход. Для запросов мимо openapi-fetch: keepalive,
 * multipart, решения очереди. */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await ownFetch(input, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), ...authHeaders() },
    credentials: "same-origin",
  });
  if (res.status === 401) auth.require();
  return res;
}

export const useAuthNeeded = () => useSyncExternalStore(auth.subscribe, auth.needed, auth.needed);
export const useAuthToken = () => useSyncExternalStore(auth.subscribe, auth.token, auth.token);

/** Адрес файла API для <img>: без токена — как есть; с токеном — blob-адрес по запросу с заголовком; onLost — запрос
 * не удался. */
export function useAuthedSrc(url: string | null | undefined, onLost?: () => void): string | undefined {
  const tok = useAuthToken();
  const lost = useRef(onLost);
  lost.current = onLost;
  const [src, setSrc] = useState<string | undefined>(tok ? undefined : (url ?? undefined));
  useEffect(() => {
    if (!url) return setSrc(undefined);
    if (!tok) return setSrc(url);
    let live = true;
    let made: string | null = null;
    globalThis
      .fetch(url, { headers: authHeaders(), credentials: "same-origin" })
      .then((r) => (r.ok ? r.blob() : Promise.reject(r)))
      .then((b) => {
        made = URL.createObjectURL(b);
        if (live) setSrc(made);
      })
      .catch(() => {
        if (!live) return;
        setSrc(undefined);
        lost.current?.();
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url, tok]);
  return src;
}

// во вкладке открываем только то, что браузер показывает сам и не исполняет; HTML и прочее — файлом: blob-адрес
// живёт в нашем источнике и потерял бы CSP sandbox, с которой служба отдаёт файлы базы
const SHOWN = /^(application\/pdf|image\/(png|jpeg|gif|webp|avif)|text\/plain)\b/;

/** Открыть или скачать файл API с токеном (обычная ссылка заголовок не несёт). Без токена — false: пусть сработает ссылка. */
export async function openAuthed(url: string, opts: { download?: boolean } = {}): Promise<boolean> {
  if (!token) return false;
  const r = await globalThis.fetch(url, { headers: authHeaders(), credentials: "same-origin" });
  if (r.status === 401) {
    auth.require();
    return true;
  }
  if (!r.ok) return true;
  const blob = await r.blob();
  const href = URL.createObjectURL(blob);
  const type = (r.headers.get("content-type") ?? blob.type).split(";")[0]?.trim() ?? "";
  if (!opts.download && SHOWN.test(type)) window.open(href, "_blank", "noopener");
  else {
    const a = document.createElement("a");
    a.href = href;
    a.download = nameFrom(r.headers.get("content-disposition")) ?? "amemo-file";
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return true;
}

type Writable = WritableStream<Uint8Array> & {
  write: (b: Blob) => Promise<void>;
  close: () => Promise<void>;
};
type SavePicker = (o: { suggestedName?: string }) => Promise<{ createWritable: () => Promise<Writable> }>;

const download = (href: string, name: string) => {
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
};

/** Сохранить файл API туда, куда выберет человек: окно «Сохранить как» (File System Access — Chromium и WebView2
 * приложения), иначе — обычная загрузка в «Загрузки». name — имя по умолчанию; без него — из ответа службы. init —
 * запрос не GET (файл ключа: POST с паролем в теле). Отмена окна — не ошибка: ответ false — файл не записан; true —
 * записан или ушёл в обычную загрузку (её отмену браузер не сообщает). */
export async function saveFile(
  url: string,
  name?: string,
  init?: RequestInit,
  /** the answer first, the save window after (the key file): a refused request leaves no empty file and never
   * clears a good copy chosen for replacement (File System Access empties the chosen file before it returns) */
  answerFirst = false,
): Promise<boolean> {
  const pick = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (!pick && !token && !init) {
    download(url, name ?? "");
    return true;
  }
  const choose = async (suggestedName: string) => {
    try {
      return await pick?.call(window, { suggestedName });
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancel" as const;
      return undefined; // окно недоступно (например, истекло действие человека) — обычная загрузка
    }
  };
  // окно выбора — сразу по щелчку: браузер открывает его только в ответ на действие человека
  const early = name && !answerFirst ? await choose(name) : undefined;
  if (early === "cancel") return false;
  const headers = { ...authHeaders(), ...(init?.headers as Record<string, string> | undefined) };
  const r = await ownFetch(url, { ...init, headers, credentials: "same-origin" });
  if (r.status === 401) {
    auth.require();
    return false;
  }
  if (!r.ok) throw await problemFromResponse(r);
  const fileName = name ?? nameFrom(r.headers.get("content-disposition")) ?? "amemo-file";
  const handle = early ?? (await choose(fileName));
  if (handle === "cancel") return false;
  if (handle && r.body) {
    await r.body.pipeTo(await handle.createWritable());
    return true;
  }
  const href = URL.createObjectURL(await r.blob());
  download(href, fileName);
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return true;
}

/** Имя файла из Content-Disposition: filename* (UTF-8) важнее простого filename. */
export function nameFrom(cd: string | null): string | undefined {
  if (!cd) return undefined;
  const node = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (node?.[1]) return decodeURIComponent(node[1]);
  return cd.match(/filename="?([^";]+)"?/i)?.[1];
}
