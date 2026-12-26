// The private key addresses of the own service (net-5): the one-time window, the key file, the words, entering a key.
// Every address with the secret takes `window` and answers no-store; only the person of their own app reaches them.
import type { TFunction } from "i18next";
import { saveFile } from "../../../api/auth";
import { api, data } from "../../../api/client";
import { ApiError, errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";

export type Identity = components["schemas"]["Identity"];
export type KeyFound = components["schemas"]["KeyFound"];
export type KeyOpener = components["schemas"]["KeyOpener"];
export type KeyState = NonNullable<Identity["key"]>["state"];
export const MIN_PASSWORD = 12;

export const IDENTITY = ["identity"] as const;

export async function keyWindow(purpose: "save" | "words" | "enter" | "new"): Promise<string> {
  return data(await api.POST("/identity/window", { body: { for: purpose } })).window;
}

/** amemo-key-K7QF.json: the first four characters of the shown id. */
export const fileName = (shown: string) => `amemo-key-${shown.slice(0, 4)}.json`;

/** Characters of a password as the service counts them (NFC). */
export const length = (password: string) => [...password.normalize("NFC")].length;

/** The key file into the place the person picks; false — the save window was cancelled. */
export function saveKeyFile(win: string, shown: string, password?: string): Promise<boolean> {
  const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
  return saveFile(`${origin}/api/v1/identity/save`, fileName(shown), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(password === undefined ? { window: win } : { window: win, password }),
  });
}

/** The refusal in the words of the plan table; anything else — the usual error text. */
export function keyError(e: unknown, t: TFunction): string {
  if (e instanceof ApiError) {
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
