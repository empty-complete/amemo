// Two choices that know nothing of each other (spec 2026-12-13-amemo-crystals-design, «Интерфейс»).
// What is looked at (useCrystal): «Все кристаллы» or one crystal, shared by the lists and the memory map. The address
// carries it as ?crystal=<id> (a link opens the same set) and changes nothing beyond its own page: another tab keeps
// what it shows. Without the parameter the last choice made by hand on this device applies (rememberCrystal). In the
// search crystals are filters of its own (find/chips.ts): they change neither choice.
// Where a new thought goes (useTarget): only the pill of the capture field changes it (rememberTarget).
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type Crystal = components["schemas"]["Crystal"];

/** The route parameter: a crystal id, anything else is dropped. */
export const crystalParam = z.string().uuid().optional().catch(undefined);

const KEY = "amemo.crystal";
const TARGET = "amemo.crystal.target";
const subs = new Set<() => void>();
const read = (key: string): string | null => {
  try {
    const v = window.localStorage.getItem(key);
    return v && crystalParam.parse(v) ? v : null;
  } catch {
    return null;
  }
};
/** Up to 0.1.0a19 one choice was both: once it is carried over, so thoughts go on landing where they did. */
function readTarget(): string | null {
  try {
    if (window.localStorage.getItem(TARGET) === null) window.localStorage.setItem(TARGET, read(KEY) ?? "");
  } catch {
    // without storage nothing was chosen before
  }
  return read(TARGET);
}
let remembered: string | null = typeof window === "undefined" ? null : read(KEY);
let target: string | null = typeof window === "undefined" ? null : readTarget();

/** Remember what is looked at on this device; null — «Все кристаллы». */
export function rememberCrystal(id: string | null) {
  if (id === remembered) return;
  remembered = id;
  try {
    if (id) window.localStorage.setItem(KEY, id);
    else window.localStorage.removeItem(KEY);
  } catch {
    // without storage the choice lives until a reload
  }
  for (const f of subs) f();
}
/** Remember where new thoughts go; null — the usual place. Called by the pill of the capture field alone. */
export function rememberTarget(id: string | null) {
  if (id === target) return;
  target = id;
  try {
    window.localStorage.setItem(TARGET, id ?? "");
  } catch {
    // without storage the choice lives until a reload
  }
  for (const f of subs) f();
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** Crystals in the order of the switcher: the main one first, then the others by name. */
export function sortCrystals(list: readonly Crystal[], lang: string): Crystal[] {
  const by = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  return [...list].sort((a, b) => Number(b.main) - Number(a.main) || by.compare(a.name, b.name));
}

/**
 * Where a new thought goes: the crystal chosen in the pill of the capture field, else the usual one: «Входящие», or
 * the main crystal without it. A crystal that is gone (merged, or another base) is no choice any more. `id` is what
 * the service is told, null — it places the thought itself; `crystal` is the one the field names.
 */
export function useTarget() {
  const own = useSyncExternalStore(
    subscribe,
    () => target,
    () => null,
  );
  const list = useQuery(q.crystals());
  const crystals = list.data?.crystals ?? [];
  const usual = crystals.find((c) => c.purpose === "inbox") ?? crystals.find((c) => c.main) ?? null;
  const chosen = crystals.find((c) => c.id === own) ?? null;
  return { id: chosen || !list.data ? own : null, crystal: chosen ?? usual, usual, crystals };
}

/**
 * The crystal looked at and how to change it. id is null for «Все кристаллы»; an id that is no longer an active crystal
 * (merged, or another base) counts as «Все кристаллы».
 */
export function useCrystal() {
  const fromUrl = useRouterState({
    select: (s) => (s.location.search as { crystal?: unknown }).crystal,
  });
  const mem = useSyncExternalStore(
    subscribe,
    () => remembered,
    () => null,
  );
  const list = useQuery(q.crystals());
  // a page of a new record names in its address the crystal it writes to
  const writes = useRouterState({ select: (s) => s.location.pathname === "/new" });
  const { id: own } = useTarget();
  const url = typeof fromUrl === "string" && crystalParam.parse(fromUrl) ? fromUrl : null;
  const raw = url ?? mem;
  const crystals = list.data?.crystals ?? [];
  const known = raw && list.data ? crystals.some((c) => c.id === raw) : !!raw;
  const id = raw && known ? raw : null;
  const navigate = useNavigate();
  const set = useCallback(
    (next: string | null) => {
      rememberCrystal(next);
      void navigate({
        to: ".",
        // another crystal leaves a finding's exact graph (atoms), which shows records of every crystal
        search: ((prev: Record<string, unknown>) => ({
          ...prev,
          crystal: next ?? undefined,
          atoms: undefined,
        })) as never,
        replace: true,
      });
    },
    [navigate],
  );
  return {
    id,
    /** Where the editor writes a new record; null — the service places it. */
    writeId: (writes && url) || own,
    inbox: crystals.find((c) => c.purpose === "inbox") ?? null,
    crystal: crystals.find((c) => c.id === id) ?? null,
    crystals,
    main: crystals.find((c) => c.main) ?? null,
    /** Rows name their crystal: «Все кристаллы» is chosen and there is more than one crystal. */
    labels: !id && crystals.length > 1,
    set,
    /** The list is known: until then a remembered id is sent as is. */
    ready: list.isSuccess,
  };
}
