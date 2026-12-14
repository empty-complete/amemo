// Team crystals (specs 2026-12-13-amemo-team-crystal-service-design and 2026-12-14-amemo-crystal-sync-design):
// connect, the exchange, turning synchronisation off, disconnecting, record states, publishing, and the team section.
// The team section talks to the same /team/* routes either on the team server itself (the app opened there) or through
// the member's own amemo (/crystals/{id}/team/*, forwarded with this device's token).
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, data } from "../client";
import type { components } from "../schema";
import { refreshCrystals } from "./crystals";

export type RemotePreview = components["schemas"]["RemotePreview"];
export type SyncPlan = components["schemas"]["CrystalSyncPlan"];
export type SyncRecord = components["schemas"]["SyncRecordState"];
export type PublishPreview = components["schemas"]["PublishPreview"];
export type TeamRole = components["schemas"]["TeamRole"];
export type TeamMember = components["schemas"]["TeamMember"];
export type TeamInvitation = components["schemas"]["TeamInvitation"];
export type TeamInvitationMade = components["schemas"]["TeamInvitationMade"];
export type TeamToken = components["schemas"]["TeamToken"];
export type TeamLogEntry = components["schemas"]["TeamLog"]["entries"][number];

const path = (id: string) => ({ params: { path: { id } } });

export const remoteApi = {
  /** What the invitation gives; the code is not spent. */
  preview: async (url: string, code: string) =>
    data(await api.POST("/remotes/preview", { body: { url, code } })),
  connect: async (url: string, code: string, label: string) =>
    data(await api.POST("/remotes", { body: { url, code, label } })),
  disconnect: async (crystal: string) => data(await api.DELETE("/crystals/{id}/remote", path(crystal))),
  sync: async (
    crystal: string,
    body: {
      action: "now" | "enable" | "disable" | "resend" | "resend_lost";
      confirm?: boolean;
      move_to?: string | null;
      refs?: string[];
    },
  ) => data(await api.POST("/crystals/{id}/sync", { ...path(crystal), body })),
  plan: async (crystal: string, action: "disable" | "disconnect") =>
    data(
      await api.GET("/crystals/{id}/sync/plan", {
        params: { path: { id: crystal }, query: { action } },
      }),
    ),
  publishPreview: async (crystal: string, refs: string[]) =>
    data(await api.POST("/crystals/{id}/publish/preview", { ...path(crystal), body: { refs } })),
  /** A divergence item: confirmed — take the other text; refuted — keep the current one. */
  resolve: async (item: string, outcome: "confirmed" | "refuted") =>
    data(await api.POST("/review/items/{id}/resolve", { params: { path: { id: item } }, body: { outcome } })),
  /** A merged text: a new revision from the current one (the service forwards it to the team server). */
  edit: async (ref: string, base: number | undefined, payload: Record<string, unknown>, reason: string) =>
    data(
      await api.POST("/submit", {
        body: {
          proposals: [{ target: "atom", record_id: ref, base_revision: base, payload }],
          reason,
        } as never,
      }),
    ),
  publish: async (crystal: string, refs: string[], withLinks: boolean) =>
    data(
      await api.POST("/crystals/{id}/publish", { ...path(crystal), body: { refs, with_links: withLinks } }),
    ),
};

export const teamQ = {
  /** Records of a connected crystal that are not ordinary (unsent, rejected, diverged, lost). */
  records: (crystal: string) =>
    queryOptions({
      queryKey: ["sync-records", crystal],
      queryFn: async () => data(await api.GET("/crystals/{id}/sync/records", path(crystal))),
      staleTime: 15_000,
    }),
  plan: (crystal: string, action: "disable" | "disconnect") =>
    queryOptions({
      queryKey: ["sync-plan", crystal, action],
      queryFn: () => remoteApi.plan(crystal, action),
      gcTime: 0,
      retry: false,
    }),
  publishPreview: (crystal: string, refs: string[]) =>
    queryOptions({
      queryKey: ["publish-preview", crystal, refs],
      queryFn: () => remoteApi.publishPreview(crystal, refs),
      gcTime: 0,
      retry: false,
    }),
};

/** After an exchange, a resend or a disconnect: lists, counts and record marks can change. */
export function refreshTeam(qc: QueryClient) {
  refreshCrystals(qc);
  for (const key of ["sync-records", "review", "review-items", "team"])
    void qc.invalidateQueries({ queryKey: [key] });
}

/** The /team/* routes, where they are: on the team server itself (server) or through this amemo (crystal id). */
export type TeamPlace = { kind: "server" } | { kind: "remote"; crystal: string };

export function teamApi(place: TeamPlace) {
  if (place.kind === "server")
    return {
      members: async () => data(await api.GET("/team/members")),
      setRole: async (uid: string, role: TeamRole) =>
        data(await api.PATCH("/team/members/{uid}", { params: { path: { uid } }, body: { role } })),
      remove: async (uid: string) =>
        data(await api.DELETE("/team/members/{uid}", { params: { path: { uid } } })),
      invitations: async () => data(await api.GET("/team/invitations")),
      invite: async (body: { role?: TeamRole; member?: string; days?: number; hours?: number }) =>
        data(await api.POST("/team/invitations", { body })),
      cancel: async (id: string) => {
        await api.DELETE("/team/invitations/{id}", { params: { path: { id } } });
      },
      tokens: async (all: boolean) =>
        data(await api.GET("/team/tokens", { params: { query: all ? { all } : {} } })),
      revoke: async (id: string) => data(await api.DELETE("/team/tokens/{id}", { params: { path: { id } } })),
      log: async () => data(await api.GET("/team/log", { params: { query: { limit: 200 } } })),
    };
  const id = place.crystal;
  return {
    members: async () => data(await api.GET("/crystals/{id}/team/members", path(id))),
    setRole: async (uid: string, role: TeamRole) =>
      data(
        await api.PATCH("/crystals/{id}/team/members/{uid}", {
          params: { path: { id, uid } },
          body: { role },
        }),
      ),
    remove: async (uid: string) =>
      data(await api.DELETE("/crystals/{id}/team/members/{uid}", { params: { path: { id, uid } } })),
    invitations: async () => data(await api.GET("/crystals/{id}/team/invitations", path(id))),
    invite: async (body: { role?: TeamRole; member?: string; days?: number; hours?: number }) =>
      data(await api.POST("/crystals/{id}/team/invitations", { ...path(id), body })),
    cancel: async (iid: string) => {
      await api.DELETE("/crystals/{id}/team/invitations/{iid}", { params: { path: { id, iid } } });
    },
    tokens: async (all: boolean) =>
      data(
        await api.GET("/crystals/{id}/team/tokens", {
          params: { path: { id }, query: all ? { all } : {} },
        }),
      ),
    revoke: async (tid: string) =>
      data(await api.DELETE("/crystals/{id}/team/tokens/{tid}", { params: { path: { id, tid } } })),
    log: async () =>
      data(await api.GET("/crystals/{id}/team/log", { params: { path: { id }, query: { limit: 200 } } })),
  };
}
export type TeamApi = ReturnType<typeof teamApi>;
