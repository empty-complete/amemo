// «Токены» и «Кто приглашает» (spec 2026-12-24-amemo-crystal-access-design): the token for an agent, revoking a list,
// «Приглашают», removal with those who joined within 7 days and a device invitation that closes the earlier ones. On
// the team server itself or through the member's own amemo, like teamSection.ts. An older server has no
// /team/settings: settings() fails with 404 and the section says «Сервер старее.».

import { api, data } from "../client";
import { ApiError } from "../errors";
import type { components } from "../schema";
import type { TeamPlace } from "./teamSection";

export type TeamSettings = components["schemas"]["TeamSettings"];
export type TeamAgentToken = components["schemas"]["TeamAgentToken"];

export function teamInvitesApi(place: TeamPlace) {
  if (place.kind === "server")
    return {
      settings: async () => data(await api.GET("/team/settings")),
      setPassOn: async (pass_on: boolean) => data(await api.PUT("/team/settings", { body: { pass_on } })),
      agentToken: async (name: string) =>
        data(await api.POST("/team/tokens", { body: { agent: true, name } })),
      revokeMany: async (tokens: string[]) =>
        data(await api.POST("/team/tokens/revoke", { body: { tokens } })),
      removeWithChain: async (uid: string, chain: boolean) =>
        data(
          await api.DELETE("/team/members/{uid}", {
            params: { path: { uid }, query: chain ? { chain: "1" } : {} },
          }),
        ),
      inviteDevice: async (member: string, close: string[]) =>
        data(await api.POST("/team/invitations", { body: { member, hours: 24, close } })),
      /** «Впустить» after a restore from a copy (net-10). */
      admit: async () => data(await api.POST("/team/admit")),
    };
  const id = place.crystal;
  return {
    settings: async () => data(await api.GET("/crystals/{id}/team/settings", { params: { path: { id } } })),
    admit: async () => data(await api.POST("/crystals/{id}/team/admit", { params: { path: { id } } })),
    setPassOn: async (pass_on: boolean) =>
      data(await api.PUT("/crystals/{id}/team/settings", { params: { path: { id } }, body: { pass_on } })),
    agentToken: async (name: string) =>
      data(
        await api.POST("/crystals/{id}/team/tokens", {
          params: { path: { id } },
          body: { agent: true, name },
        }),
      ),
    revokeMany: async (tokens: string[]) =>
      data(
        await api.POST("/crystals/{id}/team/tokens/revoke", { params: { path: { id } }, body: { tokens } }),
      ),
    removeWithChain: async (uid: string, chain: boolean) =>
      data(
        await api.DELETE("/crystals/{id}/team/members/{uid}", {
          params: { path: { id, uid }, query: chain ? { chain: "1" } : {} },
        }),
      ),
    inviteDevice: async (member: string, close: string[]) =>
      data(
        await api.POST("/crystals/{id}/team/invitations", {
          params: { path: { id } },
          body: { member, hours: 24, close },
        }),
      ),
  };
}
export type TeamInvitesApi = ReturnType<typeof teamInvitesApi>;

/** An older server: no /team/settings (404 or 405). */
export function serverOlder(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 405);
}
