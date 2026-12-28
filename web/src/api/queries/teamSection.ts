// The /team/* routes of the team section (TeamSection only, in the lazy chunk of the team dialogs): on the team
// server itself, or through the member's own amemo (/crystals/{id}/team/*, forwarded with this device's token).
import { api, data } from "../client";
import type { components } from "../schema";
import type { TeamRole } from "./team";

const path = (id: string) => ({ params: { path: { id } } });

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
      invite: async (body: {
        role?: TeamRole;
        member?: string;
        author?: string;
        days?: number;
        hours?: number;
      }) => data(await api.POST("/team/invitations", { body })),
      /** «Кто»: authors the server knows who are not members, with their record counts. */
      authors: async () => data(await api.GET("/team/authors")).authors,
      cancel: async (id: string, keepalive = false) => {
        await api.DELETE("/team/invitations/{id}", { params: { path: { id } }, keepalive });
      },
      tokens: async (all: boolean) =>
        data(await api.GET("/team/tokens", { params: { query: all ? { all } : {} } })),
      revoke: async (id: string) => data(await api.DELETE("/team/tokens/{id}", { params: { path: { id } } })),
      log: async () => data(await api.GET("/team/log", { params: { query: { limit: 200 } } })),
      /** «Новые id» (net-6): ids that wait for the administrator. */
      ids: async () => data(await api.GET("/team/ids")),
      decideId: async (uid: string, id: string, accept: boolean) =>
        data(await api.POST("/team/ids/{uid}", { params: { path: { uid } }, body: { id, accept } })),
      /** «Чужие Pass Card: N» (net-13) and its switch. */
      people: async () => data(await api.GET("/team/people")),
      setPeople: async (brought: boolean) => data(await api.PUT("/team/people", { body: { brought } })),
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
    invite: async (body: {
      role?: TeamRole;
      member?: string;
      author?: string;
      days?: number;
      hours?: number;
    }) => data(await api.POST("/crystals/{id}/team/invitations", { ...path(id), body })),
    authors: async () =>
      (
        data(await api.GET("/crystals/{id}/team/authors", path(id))) as {
          authors: { uid: string; name: string | null; records: number }[];
        }
      ).authors,
    cancel: async (iid: string, keepalive = false) => {
      await api.DELETE("/crystals/{id}/team/invitations/{iid}", { params: { path: { id, iid } }, keepalive });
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
    ids: async () => data(await api.GET("/crystals/{id}/team/ids", path(id))) as unknown as TeamIds,
    decideId: async (uid: string, pid: string, accept: boolean) =>
      data(
        await api.POST("/crystals/{id}/team/ids/{uid}", {
          params: { path: { id, uid } },
          body: { id: pid, accept },
        }),
      ) as unknown as TeamIds,
    people: async () => data(await api.GET("/crystals/{id}/team/people", path(id))) as TeamPeople,
    setPeople: async (brought: boolean) =>
      data(await api.PUT("/crystals/{id}/team/people", { ...path(id), body: { brought } })) as TeamPeople,
  };
}
export type TeamApi = ReturnType<typeof teamApi>;
export type TeamIds = components["schemas"]["TeamIds"];
export type TeamPeople = components["schemas"]["TeamPeople"];
