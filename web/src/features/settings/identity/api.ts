// The private key addresses of the own service (net-5): the one-time window, the key file, the words, entering a key.
// Every address with the secret takes `window` and answers no-store; only the person of their own app reaches them.
import type { TFunction } from "i18next";
import { saveFile } from "../../../api/auth";
import { api, data, readDoor, setDoorCode } from "../../../api/client";
import { ApiError, errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";

export type Identity = components["schemas"]["Identity"];
export type KeyFound = components["schemas"]["KeyFound"];
export type KeyOpener = components["schemas"]["KeyOpener"];
export type KeyState = NonNullable<Identity["key"]>["state"];
export const MIN_PASSWORD = 12;

export const IDENTITY = ["identity"] as const;

export type Purpose =
  | "save"
  | "words"
  | "enter"
  | "new"
  | "revoke"
  | "mine"
  | "moved"
  | "link"
  | "card"
  | "owner";

export async function keyWindow(purpose: Purpose): Promise<string> {
  return data(await api.POST("/identity/window", { body: { for: purpose } })).window;
}

/** The ten-minute value is the service's business, never the person's: it is taken at the press, and when the
 * service says it ran out (`window`) a new one is taken and the request goes once more, without a line. */
export async function withWindow<T>(
  purpose: Purpose,
  run: (win: string) => Promise<T>,
  held?: { current: string | null },
): Promise<T> {
  return withDoor(async () => {
    const win = held?.current ?? (await keyWindow(purpose));
    if (held) held.current = win;
    try {
      return await run(win);
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "window") throw e;
      const again = await keyWindow(purpose);
      if (held) held.current = again;
      return run(again);
    }
  });
}

// keys-4: in a plain browser the first 403 door asks for the code once (DoorCode, mounted in the Profile and on
// «О кристалле»); of two mounted ones the later asks, and when it is gone, the earlier
let askers: (() => Promise<string | null>)[] = [];
export function onDoor(ask: () => Promise<string | null>): () => void {
  askers = [...askers, ask];
  return () => {
    askers = askers.filter((one) => one !== ask);
  };
}

/** run; a 403 door — ask for the code, keep it for the session and try once more. */
export async function withDoor<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const askDoor = askers.at(-1);
    if (!(e instanceof ApiError) || e.code !== "door" || !askDoor) throw e;
    setDoorCode(null);
    const code = (await askDoor())?.trim();
    if (!code) throw e;
    setDoorCode(code);
    return run();
  }
}

/** Refusals that mean the Profile is out of date (a key made in another tab, changed between two steps): read
 * GET /identity again and show nothing. */
export const STALE = new Set(["key_exists", "changed", "not_open", "not_saved"]);
export const isStale = (e: unknown) => e instanceof ApiError && STALE.has(e.code ?? "");

/** amemo-key-K7QF.json: the first four characters of the shown id. */
export const fileName = (shown: string) => `amemo-key-${shown.slice(0, 4)}.json`;

/** Characters of a password as the service counts them (NFC). */
export const length = (password: string) => [...password.normalize("NFC")].length;

/** The key file into the place the person picks; false — the save window was cancelled. */
export async function saveKeyFile(win: string, shown: string, password?: string): Promise<boolean> {
  const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
  // saveFile goes past the client: the door of the keys folder is added here, as keyDoor does for `api`
  const door = await readDoor();
  return saveFile(
    `${origin}/api/v1/identity/save`,
    fileName(shown),
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(door ? { "X-Amemo-Door": door } : {}) },
      body: JSON.stringify(password === undefined ? { window: win } : { window: win, password }),
    },
    true, // the service judges the password first: the system save window opens only with the file in hand
  );
}

/** The refusal in the words of the plan table; "" — nothing to say (the window value, a stale Profile, a check
 * that is still running); anything else — the usual error text. */
export function keyError(e: unknown, t: TFunction): string {
  if (e instanceof ApiError) {
    if (isStale(e) || e.code === "window" || e.code === "busy") return "";
    const n = e.extra.n as number | undefined;
    const count = e.extra.count as number | undefined;
    switch (e.code) {
      case "wrong_password":
        return t("identity.wrong_password");
      case "word_wrong":
        return t("identity.word_wrong", { n });
      case "words_wrong":
        return t("identity.words_wrong");
      case "not_file":
        return t("identity.not_file");
      case "update":
        return t("identity.update");
      case "same_key":
        return t("identity.same_key");
      case "simple":
        return t("identity.simple");
      case "short":
        return t("identity.short", { count });
      case "no_work":
        return t("identity.no_work");
      case "paused":
        return t("identity.paused");
      case "too_many": // net-6: five new computers a day, or twenty in all
        return e.message.includes("today") ? t("identity.tomorrow") : t("identity.too_many");
    }
  }
  return errorText(e, t("region.offline"));
}

const SHOWN = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** The id as shown (keys.shown): the first 100 bits of the 32 bytes, 20 characters in groups of four; "" — not an id. */
export function shownId(id: unknown): string {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(id)) return "";
  const raw = atob(`${id.replace(/-/g, "+").replace(/_/g, "/")}=`);
  const bits = [...raw.slice(0, 13)].map((ch) => ch.charCodeAt(0).toString(2).padStart(8, "0")).join("");
  const chars = Array.from({ length: 20 }, (_, i) => SHOWN[Number.parseInt(bits.slice(i * 5, i * 5 + 5), 2)]);
  return chars.join("").replace(/(.{4})(?=.)/g, "$1-");
}

export type Computer = NonNullable<Identity["computers"]>[number];
