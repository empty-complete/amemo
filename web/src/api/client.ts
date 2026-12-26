import createClient, { type Middleware } from "openapi-fetch";
import { i18n } from "../app/i18n";
import { langOf } from "../ui/lang";
import { auth, authHeaders } from "./auth";
import { offlineError, problemFromResponse } from "./errors";
import type { paths } from "./schema";

/** Заголовки языка для запросов к службе: подписи и фрагменты ответа — на языке интерфейса (с заменой). */
export function langHeaders(): Record<string, string> {
  return { "Accept-Language": langOf(i18n.language) };
}

const language: Middleware = {
  onRequest({ request }) {
    request.headers.set("Accept-Language", langOf(i18n.language));
    return request;
  },
};

const problems: Middleware = {
  // общая служба: токен в каждом запросе (локальная — cookie, заголовка нет)
  onRequest({ request }) {
    for (const [k, v] of Object.entries(authHeaders())) request.headers.set(k, v);
    return request;
  },
  async onResponse({ response }) {
    if (response.status === 401) auth.require();
    if (!response.ok) throw await problemFromResponse(response.clone());
    return response;
  },
  onError({ error }) {
    return offlineError(error);
  },
};

// N5B-ACC-1 (net-6): addresses that touch the private key want the door of the keys folder; the desktop app of this
// system user reads it (key_door). A plain browser has none: the service answers 403 door, nothing else breaks.
let door: Promise<string | null> | null = null;
type Invoke = { core?: { invoke<T>(cmd: string): Promise<T> } };
export function readDoor(): Promise<string | null> {
  if (!door) {
    const t =
      typeof window === "undefined" ? undefined : (window as unknown as { __TAURI__?: Invoke }).__TAURI__;
    door = t?.core ? t.core.invoke<string>("key_door").catch(() => null) : Promise.resolve(null);
    // a refused read is tried again next time (the service may have made the file since)
    void door.then((v) => {
      if (v == null) door = null;
    });
  }
  return door;
}

const keyDoor: Middleware = {
  async onRequest({ request }) {
    if (request.method !== "POST" || !new URL(request.url).pathname.includes("/api/v1/identity/"))
      return request;
    const value = await readDoor();
    if (value) request.headers.set("X-Amemo-Door", value);
    return request;
  },
};

/** Клиент контракта v1; компоненты к нему не обращаются напрямую, только через api/queries. */
const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
// fetch берётся при каждом запросе: моки и обёртки, поставленные позже, тоже работают
export const api = createClient<paths>({
  baseUrl: `${origin}/api/v1`,
  fetch: (req) => globalThis.fetch(req),
});
api.use(language, keyDoor, problems);

/** Достать данные ответа openapi-fetch или бросить ApiError. */
export function data<T>(r: { data?: T; error?: unknown }): T {
  if (r.error !== undefined || r.data === undefined) throw r.error ?? new Error("пустой ответ");
  return r.data;
}
