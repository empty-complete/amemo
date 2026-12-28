import createClient, { type Middleware } from "openapi-fetch";
import { i18n } from "../app/i18n";
import { langOf } from "../ui/lang";
import { auth, authHeaders } from "./auth";
import { offlineError, problemFromResponse } from "./errors";
import { KeptRequest, ownFetch } from "./renew";
import type { paths } from "./schema";
import { withWord } from "./word";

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
// system user reads it (key_door). A plain browser asks for it once («Код», printed by `amemo identity`) and keeps it
// for the session of the browser (keys-4).
let door: Promise<string | null> | null = null;
const DOOR_CODE = "amemo.door";
const storedCode = (): string | null => {
  try {
    return sessionStorage.getItem(DOOR_CODE);
  } catch {
    return null;
  }
};
/** The code the person typed in a plain browser; null forgets it. */
export function setDoorCode(code: string | null): void {
  try {
    if (code) sessionStorage.setItem(DOOR_CODE, code);
    else sessionStorage.removeItem(DOOR_CODE);
  } catch {
    // no session storage: the code is asked again next time
  }
  door = null;
}
type Invoke = { core?: { invoke(cmd: string, args?: { word: string }): Promise<string> } };
export function readDoor(): Promise<string | null> {
  if (!door) {
    const t =
      typeof window === "undefined" ? undefined : (window as unknown as { __TAURI__?: Invoke }).__TAURI__;
    const core = t?.core;
    door = core
      ? withWord((word) => (word ? core.invoke("key_door", word) : core.invoke("key_door"))).catch(() => null)
      : Promise.resolve(storedCode());
    // a refused read is tried again next time (the service may have made the file since)
    void door.then((v) => {
      if (v == null) door = null;
    });
  }
  return door;
}

/** The addresses that want the door: the private key, the own card, what the owner of a crystal signs (_person in the
 * service), and the question whether the change of the owner is signed here. */
const DOORS: Record<string, RegExp> = {
  POST: /\/api\/v1\/(identity\/|people\/me\/sign$|crystals\/[^/]+\/about\/(moved|owner)$)/,
  GET: /\/api\/v1\/crystals\/[^/]+\/about\/owner$/,
};

const keyDoor: Middleware = {
  async onRequest({ request }) {
    if (!DOORS[request.method]?.test(new URL(request.url).pathname)) return request;
    const value = await readDoor();
    if (value) request.headers.set("X-Amemo-Door", value);
    return request;
  },
};

/** Клиент контракта v1; компоненты к нему не обращаются напрямую, только через api/queries. */
const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
// fetch берётся при каждом запросе (ownFetch): моки и обёртки, поставленные позже, тоже работают
export const api = createClient<paths>({
  baseUrl: `${origin}/api/v1`,
  Request: KeptRequest,
  fetch: (req) => ownFetch(req),
});
api.use(language, keyDoor, problems);

/** Достать данные ответа openapi-fetch или бросить ApiError. */
export function data<T>(r: { data?: T; error?: unknown }): T {
  if (r.error !== undefined || r.data === undefined) throw r.error ?? new Error("пустой ответ");
  return r.data;
}
