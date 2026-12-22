// The chosen crystal (spec 2026-12-13-amemo-crystals-design, «Интерфейс»): «Все кристаллы» or one crystal, shared by
// home, records, search and the memory map. The address carries it as ?crystal=<id> (a link opens the same set);
// without the parameter the last choice on this device applies, so the choice survives screens and reloads.
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { z } from "zod";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type Crystal = components["schemas"]["Crystal"];

/** The route parameter: a crystal id, anything else is dropped. */
export const crystalParam = z.string().uuid().optional().catch(undefined);

const KEY = "amemo.crystal";
const subs = new Set<() => void>();
const read = (): string | null => {
  try {
    const v = window.localStorage.getItem(KEY);
    return v && crystalParam.parse(v) ? v : null;
  } catch {
    return null;
  }
};
let remembered: string | null = typeof window === "undefined" ? null : read();

/** Remember a choice on this device; null — «Все кристаллы». */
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
 * The chosen crystal and how to change it. id is null for «Все кристаллы»; an id that is no longer an active crystal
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
  const url = typeof fromUrl === "string" && crystalParam.parse(fromUrl) ? fromUrl : null;
  const raw = url ?? mem;
  const crystals = list.data?.crystals ?? [];
  const known = raw && list.data ? crystals.some((c) => c.id === raw) : !!raw;
  const id = raw && known ? raw : null;
  // a link with ?crystal= becomes the remembered choice too
  useEffect(() => {
    if (url && list.data?.crystals.some((c) => c.id === url)) rememberCrystal(url);
  }, [url, list.data]);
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
    writeId: raw,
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
