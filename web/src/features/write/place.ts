// Место записи (разд. 5.9): о чём будет новая запись — выбранный атом, объект страницы или то, о чём открытая запись.
import { useRouterState } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

let node: { ref: string; label: string } | null = null;
const subs = new Set<() => void>();
const emit = () => {
  for (const s of subs) s();
};
const sub = (fn: () => void) => {
  subs.add(fn);
  return () => subs.delete(fn);
};

interface Editors {
  capture: () => void;
  full: () => void;
}
let editors: Editors | null = null;

export const placeStore = {
  bindEditors(next: Editors | null) {
    editors = next;
  },
  openCapture() {
    editors?.capture();
  },
  setMapNode(s: { ref: string; label: string } | null) {
    node = s;
    emit();
  },
  // Legacy bare-N entry point shared with the graph.
  openQuick(open = true) {
    if (open) editors?.full();
  },
};

const useMapNode = () =>
  useSyncExternalStore(
    sub,
    () => node,
    () => node,
  );

/** ref, о котором писать по умолчанию: атом → объект страницы → «о чём» открытой записи (её ref; подпись — в окне). */
export function useWritePlace(): { ref: string | null; label: string | null } {
  const s = useMapNode();
  const path = useRouterState({ select: (st) => decodeURIComponent(st.location.pathname) });
  if (s) return s;
  const ent = path.match(/^\/entity\/(ent:[^/]+)/);
  if (ent) return { ref: ent[1] ?? null, label: null };
  const atom = path.match(/^\/atom\/(atm:[^/]+)/);
  if (atom) return { ref: atom[1] ?? null, label: null };
  return { ref: null, label: null };
}
