// Keys whose app still has the earlier address. The service cannot mark them (a key has no address of its own), so
// this computer remembers when the address changed: a key that has come after that is well.
import { keep, recalled } from "../../ui/remember";
import type { Place } from "./connections";

const KEY = "moved-keys";
type Times = Record<string, string>;

function read(): Times {
  try {
    const kept: unknown = JSON.parse(recalled(KEY) || "{}");
    return kept && typeof kept === "object" ? (kept as Times) : {};
  } catch {
    return {};
  }
}

export const movedKeys = {
  /** The address has changed: these keys lead to the earlier one. */
  add(ids: string[]) {
    const at = new Date().toISOString();
    keep(KEY, JSON.stringify({ ...read(), ...Object.fromEntries(ids.map((id) => [id, at])) }));
  },
  /** The earlier address is back. */
  drop(ids: string[]) {
    keep(KEY, JSON.stringify(Object.fromEntries(Object.entries(read()).filter(([id]) => !ids.includes(id)))));
  },
  among(places: Place[]): ReadonlySet<string> {
    const times = read();
    const waits = (p: Place) => {
      const at = times[p.id];
      return !!at && (!p.last_seen || Date.parse(p.last_seen) < Date.parse(at));
    };
    return new Set(places.filter(waits).map((p) => p.id));
  },
};
