// «Подключения» (спецификация 2026-12-15, часть 1 и мастер): программы этой машины и их подключение к amemo.
// Данные — GET /connections; действия — POST /connections/connect, /check, /wizard (только человек приложения).
// Доступ из облака — GET /cloud-access другой ветки: 404 — шага в мастере нет (проверка возможности).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { authHeaders } from "../../api/auth";
import { api, data, langHeaders } from "../../api/client";
import { ApiError, offlineError, problemFromResponse } from "../../api/errors";
import { q } from "../../api/queries";
import { ownFetch } from "../../api/renew";
import type { components } from "../../api/schema";
import { addressPending, useAskAway } from "../cloud/api";

export type Connections = components["schemas"]["Connections"];
export type ConnectionRow = components["schemas"]["ConnectionRow"];
export type ConnectionResult = components["schemas"]["ConnectionResult"];
export type ConnectionCheck = components["schemas"]["ConnectionCheck"];

const KEY = ["connections"] as const;
/** What each agent sees (rights/rights.ts): a program just connected or let go stands there too. */
const AGENTS = ["rights-agents"];

/** The section exists for the owner of a personal service (a team server or a shared service answers 404); the
 * wizard opens by itself only for the person of the local app. */
export function useCanConnect(local = false): boolean {
  // the shell's gate only reads the session others loaded: it must not start or retry a session request itself
  const session = useQuery({ ...q.session(), enabled: !local });
  const s = session.data;
  return !!s && !!s.owner && !s.role && (!local || !!s.local);
}

type Seen = Pick<CloudAccess, "enabled" | "state" | "grants">;

/** The kept rows say something else than the cloud access does now: they were read before the change. The service
 * makes them of the same state (http_connections): off — needs_cloud, open without a ready address — address_wait,
 * on — connected by the grants. A grant without a row of its own (a second account) costs one more reading. */
function behind(rows: ConnectionRow[], state: Seen["state"], grants: number): boolean {
  const chats = rows.filter((r) => r.kind === "cloud");
  if (!chats.length) return false;
  if (state !== "on") {
    const reason = state === "off" ? "needs_cloud" : "address_wait";
    return chats.some((r) => r.reason !== reason);
  }
  return chats.some((r) => r.reason) || chats.filter((r) => r.state === "connected").length !== grants;
}

/** The cloud-chat rows (ChatGPT, claude.ai) come from GET /connections, their truth from the cloud access:
 * when access opens, closes, becomes ready or a chat is let in or revoked, the rows are read again at once; also when
 * the first state seen here does not agree with rows kept from an earlier visit. */
export function useRowsFollowCloud(s: Seen | null | undefined) {
  const qc = useQueryClient();
  const sign = s ? `${s.enabled}|${s.state}|${s.grants}` : "";
  const state = s?.state ?? "off";
  const grants = s?.grants ?? 0;
  const last = useRef("");
  useEffect(() => {
    if (!sign || sign === last.current) return;
    const kept = qc.getQueryData<Connections>(KEY)?.programs ?? [];
    if (last.current || behind(kept, state, grants)) void qc.invalidateQueries({ queryKey: KEY });
    last.current = sign;
  }, [sign, state, grants, qc]);
}

/** Programs and their state. A service without /connections (404) — undefined, quietly and without retries. */
export function useConnections(enabled = true) {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => data(await api.GET("/connections")),
    enabled,
    staleTime: 30_000,
    retry: (n, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 403)) && n < 1,
  });
}

export function useConnectionActions() {
  const qc = useQueryClient();
  return {
    connect: useMutation({
      mutationFn: async (program: string) =>
        data(await api.POST("/connections/connect", { body: { program } })),
      onSuccess: (done) => {
        const { results: _results, ...rest } = done;
        qc.setQueryData(KEY, rest as Connections);
        void qc.invalidateQueries({ queryKey: AGENTS });
      },
    }),
    /** Replace an amemo entry the person wrote: one program, only after the confirmation that showed both texts. */
    replace: useMutation({
      mutationFn: async ({ program, shown }: { program: string; shown: string }) =>
        data(await api.POST("/connections/connect", { body: { program, replace: true, shown } })),
      onSuccess: (done) => {
        const { results: _results, ...rest } = done;
        qc.setQueryData(KEY, rest as Connections);
        void qc.invalidateQueries({ queryKey: AGENTS });
      },
    }),
    /** «Отключить»: remove only what amemo wrote into the program's settings, after the confirmation. */
    disconnect: useMutation({
      mutationFn: async (program: string) =>
        data(await api.POST("/connections/disconnect", { body: { program } })),
      onSuccess: (done) => {
        const { results: _results, ...rest } = done;
        qc.setQueryData(KEY, rest as Connections);
        void qc.invalidateQueries({ queryKey: AGENTS });
      },
    }),
    check: useMutation({
      mutationFn: async (program: string) =>
        data(await api.POST("/connections/check", { body: { program } })),
    }),
    finishWizard: useMutation({
      mutationFn: async (steps: Record<string, "accepted" | "skipped">) =>
        data(await api.POST("/connections/wizard", { body: { steps } })),
      onSuccess: () => {
        qc.setQueryData<Connections>(KEY, (old) => (old ? { ...old, wizard_due: false } : old));
      },
    }),
  };
}

/** Which mark a program gets (web/src/assets/providers); a program without one gets the neutral agent mark. */
export function markOf(id: string): string {
  if (id.startsWith("claude")) return "claude";
  if (id === "codex" || id === "chatgpt") return "openai";
  return id;
}

/** The one action a row offers, by priority. */
export function mainAction(row: ConnectionRow): ConnectionRow["actions"][number] | null {
  for (const a of ["update_plugin", "fix", "connect", "plugin_zip", "check"] as const) {
    if (row.actions.includes(a)) return a;
  }
  return null;
}

/** What «Подключить всё» does with a program, as the service judges it (connections.connect_all). */
const WORK = ["connect", "fix", "update_plugin", "plugin_zip"] as const;

/** Programs the wizard connects with one «Принять»: found, on this computer, not connected yet or waiting for
 * «Исправить». A program whose settings hold the person's own amemo entry next to amemo's (conflict) needs the
 * person's decision instead. */
export function toConnect(rows: ConnectionRow[]): ConnectionRow[] {
  return rows.filter(
    (r) => r.kind === "agent" && r.installed && !r.conflict && WORK.some((a) => r.actions.includes(a)),
  );
}

/** Found programs that wait for the person's choice: two descriptions of amemo in their settings. */
export const toDecide = (rows: ConnectionRow[]) => rows.filter((r) => r.installed && !!r.conflict);

// --- доступ из облака (ветка feat/cloud-access): только по проверке возможности ---

/** GET /cloud-access по контракту (feat/cloud-access): тот же ответ читает блок «Облачные чаты». */
export type CloudAccess = components["schemas"]["CloudAccess"];

const CLOUD = ["cloud-access"] as const;
const origin = typeof location === "undefined" ? "http://localhost" : location.origin;

async function cloudCall(method: "GET" | "POST", path: string): Promise<CloudAccess | null> {
  let response: Response;
  try {
    response = await ownFetch(`${origin}/api/v1${path}`, {
      method,
      credentials: "same-origin",
      headers: {
        ...authHeaders(),
        ...langHeaders(),
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
  } catch (e) {
    throw offlineError(e);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw await problemFromResponse(response);
  return (await response.json()) as CloudAccess;
}

/** null — the service has no cloud access yet (404): the wizard leaves the step out. While access is on without a
 * ready address it is asked again: a lost address comes back by itself too. */
export function useCloudAccess(enabled: boolean) {
  const away = useAskAway();
  return useQuery({
    queryKey: CLOUD,
    queryFn: () => cloudCall("GET", "/cloud-access"),
    enabled,
    retry: false,
    refetchInterval: (query) => {
      const s = query.state.data;
      return addressPending(s) || (s?.enabled && s.state === "error") ? 2_000 : false;
    },
    refetchIntervalInBackground: away,
  });
}

export function useCloudStart() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => cloudCall("POST", "/cloud-access/start"),
    onSuccess: (s) => qc.setQueryData(CLOUD, s),
  });
}

/** Skipping the step while the address is still being made: switch access off again (never left on without an address). */
export function useCloudStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => cloudCall("POST", "/cloud-access/stop"),
    onSuccess: (s) => qc.setQueryData(CLOUD, s),
  });
}

/** «Подключить чат»: for ten minutes a chat's sign-in reaches the list in «Облачные чаты». */
export function useCloudWindow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => cloudCall("POST", "/cloud-access/window"),
    onSuccess: (s) => qc.setQueryData(CLOUD, s),
  });
}

/** The cloud step exists when amemo can give an address by itself, or the person has their own. */
export const cloudStep = (s: CloudAccess | null | undefined) => !!s && (s.one_button || s.own_address);
