// «Приложения»: the programs of this computer and of its WSL distributions, the sites and the keys, grouped by the
// service into families (GET /connections). Here is what is read and what a press does; how a row looks — view.ts.
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { POLL } from "../cloud/api";
import { visit } from "./visit";

export type Connections = components["schemas"]["Connections"];
export type Family = components["schemas"]["ConnectionFamily"];
export type Place = components["schemas"]["ConnectionPlace"];
type Done = components["schemas"]["ConnectionsDone"];
type Result = components["schemas"]["ConnectionResult"];
type Look = components["schemas"]["ConnectionsLook"];

export const CONNECTIONS = ["connections"] as const;
/** What each agent sees (rights/rights.ts): a program just connected or let go stands there too. */
const AGENTS = ["rights-agents"];

/** The page exists for the owner of a personal service (a team server or a shared service answers 404); the step of
 * the first launch only for the person of the local app. */
export function useCanConnect(local = false): boolean {
  // the shell's gate only reads the session others loaded: it must not start or retry a session request itself
  const session = useQuery({ ...q.session(), enabled: !local });
  const s = session.data;
  return !!s && !!s.owner && !s.role && (!local || !!s.local);
}

export const placesOf = (all: Connections | undefined): Place[] =>
  all?.families.flatMap((f) => f.places) ?? [];

/** Something changes there by itself: a program is being connected or has not called yet, an address is on its way. */
const stirs = (p: Place) =>
  p.state === "connecting" || p.state === "waiting" || (p.state === "step" && visit.now().pressed.has(p.id));

/** Families and their places. live — the page is open: it is read again as it opens, and while a place waits.
 * A service without /connections (404) — undefined, quietly and without retries. */
export function useConnections(enabled = true, live = false) {
  return useQuery({
    queryKey: CONNECTIONS,
    queryFn: async () => data(await api.GET("/connections")),
    enabled,
    staleTime: 30_000,
    refetchOnMount: live ? "always" : true,
    refetchInterval: (query) => (live && placesOf(query.state.data).some(stirs) ? POLL : false),
    retry: (n, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 403)) && n < 1,
  });
}

/** The answer of a press says the page anew. */
function accept(client: QueryClient, done: Done): Result[] {
  const { results, ...rest } = done;
  client.setQueryData<Connections>(CONNECTIONS, rest);
  void client.invalidateQueries({ queryKey: AGENTS });
  return results;
}

/** While «Подключить всё» of a family works, this stands in visit.work beside its places. */
export const familyWork = (family: string) => `family:${family}`;

/** What the buttons of the page ask the service for. ids — the places that are in work meanwhile. */
function calls(client: QueryClient) {
  const press = async (ids: string[], ask: () => Promise<Done>, off?: "off") => {
    const free = visit.work(ids, off);
    try {
      return accept(client, await ask());
    } finally {
      free();
    }
  };
  const one = async (id: string, ask: () => Promise<Done>, off?: "off") => (await press([id], ask, off))[0];
  return {
    connect: (id: string) =>
      one(id, async () => data(await api.POST("/connections/connect", { body: { program: id } }))),
    /** Every place of a family that a press can connect; a distribution nobody looked into is looked into. */
    connectAll: (family: "claude" | "chatgpt", ids: string[]) =>
      press([...ids, familyWork(family)], async () =>
        data(await api.POST("/connections/connect", { body: { program: "all", family } })),
      ),
    /** In the place of an entry the person wrote: only after the window that showed both. */
    replace: (id: string, shown: string) =>
      one(id, async () =>
        data(await api.POST("/connections/connect", { body: { program: id, replace: true, shown } })),
      ),
    disconnect: (id: string) =>
      one(id, async () => data(await api.POST("/connections/disconnect", { body: { program: id } })), "off"),
    /** Into a WSL distribution: wakes it and finds the programs in it. */
    look: async (id: string): Promise<{ found: Place[]; reason: Look["reason"] }> => {
      const free = visit.work([id]);
      try {
        const {
          found,
          reason,
          place: _place,
          detail: _detail,
          ...rest
        } = data(await api.POST("/connections/look", { body: { place: id } }));
        client.setQueryData<Connections>(CONNECTIONS, rest);
        return { found: placesOf(rest).filter((p) => found.includes(p.id)), reason };
      } finally {
        free();
      }
    },
    check: async (id: string) => {
      const free = visit.work([id], "check");
      try {
        return data(await api.POST("/connections/check", { body: { program: id } }));
      } finally {
        free();
      }
    },
    /** The step of the first launch: answered, it never comes by itself again; without an answer there was nothing
     * to offer, and the next version of amemo looks once more. */
    seen: async (answer?: "accepted" | "skipped") => {
      await api.POST("/connections/wizard", { body: { steps: answer ? { apps: answer } : {} } });
      client.setQueryData<Connections>(CONNECTIONS, (old) => old && { ...old, wizard_due: false });
    },
  };
}

export function useConnectionCalls() {
  const client = useQueryClient();
  return useMemo(() => calls(client), [client]);
}
