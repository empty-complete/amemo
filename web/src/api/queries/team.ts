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

/** The records whose lost versions stay here after «Отправить снова»: not sent (skipped) or refused (failed). */
export const stayed = (answer: Record<string, unknown>): string[] => {
  const { skipped, failed } = answer as { skipped?: string[]; failed?: { ref: string }[] };
  return [...(skipped ?? []), ...(failed ?? []).map((f) => f.ref)];
};

export const remoteApi = {
  /** «Добавить компьютер» on the second computer: every crystal of the link amemo-add:…, a row for each (net-10). */
  pair: async (link: string) => data(await api.POST("/remotes/pair", { body: { link } })),
  /** «Подключить» for a crystal of this base without a connection: the login by key (net-10). moved — «Перейти»:
   * the service takes the address of the owner's statement it checked, never one of the page. */
  key: async (crystal: string, moved = false) =>
    data(
      await api.POST("/crystals/{id}/remote/key", {
        params: { path: { id: crystal } },
        ...(moved ? { body: { moved: true } } : {}),
      }),
    ),
  /** «Подключить» for a crystal of a key file entered just now (net-10): the service takes the address only if that
   * file named it in the last 10 minutes. */
  keyAt: async (url: string, crystal: string) =>
    data(await api.POST("/remotes/key", { body: { url, crystal } })),
  /** What the invitation gives; the code is not spent. */
  /** moved — the same crystal at a new address (net-17 «Перейти»): the copy keeps its row and unsent edits */
  preview: async (url: string, code: string, moved = false) =>
    data(await api.POST("/remotes/preview", { body: moved ? { url, code, moved } : { url, code } })),
  /** name — the field «Имя»; everywhere — the line «Имя изменится везде.» was on the screen. */
  connect: async (
    url: string,
    code: string,
    opts: {
      rebuilt?: boolean | null;
      name?: string | null;
      everywhere?: boolean;
      member?: string | null;
      keep?: "full" | "brief";
      moved?: boolean;
    } = {},
  ) =>
    data(
      await api.POST("/remotes", {
        body: {
          url,
          code,
          rebuilt: opts.rebuilt ?? null,
          name: opts.name ?? null,
          everywhere: !!opts.everywhere,
          member: opts.member ?? null,
          keep: opts.keep ?? "full",
          ...(opts.moved ? { moved: true } : {}),
        },
      }),
    ),
  /** Finish a connection whose crystal is not set up here yet (GET /crystals, unfinished). */
  finish: async (name: string) => data(await api.POST("/remotes/finish", { body: { name } })),
  disconnect: async (crystal: string) => data(await api.DELETE("/crystals/{id}/remote", path(crystal))),
  sync: async (
    crystal: string,
    body: {
      action: "now" | "enable" | "disable" | "resend" | "resend_lost" | "adopt_ontology";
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
  /** files — the ticks «Отправить» (lit-31): {digest: true or false}; a document not named stays at home. */
  publishPreview: async (crystal: string, refs: string[], files?: Record<string, boolean>) =>
    data(
      await api.POST("/crystals/{id}/publish/preview", {
        ...path(crystal),
        body: { refs, ...(files ? { files } : {}) },
      }),
    ),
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
  /** digest — of the preview the person saw (digest; digest_with_links with withLinks): required. */
  publish: async (
    crystal: string,
    refs: string[],
    withLinks: boolean,
    digest: string,
    mark = true,
    files?: Record<string, boolean>,
  ) =>
    data(
      await api.POST("/crystals/{id}/publish", {
        ...path(crystal),
        body: {
          refs,
          with_links: withLinks,
          digest,
          ...(mark ? {} : { mark: false }),
          ...(files ? { files } : {}),
        },
      }),
    ),
};

/** An answer without a body (204): only a refusal throws. */
function done(r: { error?: unknown }): void {
  if (r.error !== undefined) throw r.error;
}

/** The page of a crystal (net-8): kept here, refreshed by a click, changed by an administrator on the server. */
export const aboutApi = {
  fresh: async (crystal: string) =>
    data(await api.GET("/crystals/{id}/about", { params: { path: { id: crystal }, query: { fresh: "1" } } })),
  put: async (crystal: string, about: string | null, topics: string[]) =>
    data(await api.PUT("/crystals/{id}/about", { ...path(crystal), body: { about, topics } })),
  links: async (crystal: string) => data(await api.GET("/crystals/{id}/about/links", path(crystal))),
  makeLink: async (crystal: string, label: string | null) =>
    data(await api.POST("/crystals/{id}/about/links", { ...path(crystal), body: { label } })),
  /** keep — «Оставить»: the waiting requests by the link stay (net-14) */
  closeLink: async (crystal: string, lid: string, keep = false) =>
    done(
      await api.DELETE("/crystals/{id}/about/links/{lid}", {
        params: { path: { id: crystal, lid }, ...(keep ? { query: { keep: "1" as const } } : {}) },
      }),
    ),
  owner: async (crystal: string, uid: string) =>
    data(await api.PUT("/crystals/{id}/about/owner", { ...path(crystal), body: { uid } })),
  /** a20: to — the id the change of the owner is signed for here, or null: it goes without a signature; new — the id
   * the server names in place of the known one, for which nothing is signed */
  ownerTo: async (crystal: string, uid: string) =>
    data(await api.GET("/crystals/{id}/about/owner", { params: { path: { id: crystal }, query: { uid } } })),
  /** a20: the change of the owner with its signature; to — the id the person saw */
  signOwner: async (crystal: string, uid: string, to: string, window: string, password?: string) =>
    data(
      await api.POST("/crystals/{id}/about/owner", {
        ...path(crystal),
        body: password ? { uid, to, window, opener: { password } } : { uid, to, window },
      }),
    ),
  look: async (link: string) => data(await api.POST("/about/look", { body: { link } })),
  /** net-17: the statement at an address the person pasted, or the pasted statement itself («Заявление» of the owner,
   * which asks nobody), checked by the remembered owner id */
  moved: async (crystal: string, pasted: string) =>
    data(
      await api.POST("/crystals/{id}/moved", {
        ...path(crystal),
        body: pasted.startsWith("{") ? { statement: pasted } : { url: pasted },
      }),
    ).moved,
  /** net-17 «Подписать»: the owner signs the new address; the server takes it when it answers */
  signMoved: async (crystal: string, url: string, window: string, password?: string) =>
    data(
      await api.POST("/crystals/{id}/about/moved", {
        ...path(crystal),
        body: password ? { url, window, opener: { password } } : { url, window },
      }),
    ),
  addNeighbour: async (crystal: string, page: components["schemas"]["AboutPublic"]) =>
    data(
      await api.POST("/crystals/{id}/neighbours", {
        ...path(crystal),
        body: {
          link: page.link ?? "",
          crystal: page.crystal.id,
          url: page.url ?? "",
          name: page.crystal.name,
          about: page.about ?? null,
          topics: page.topics,
          records: page.records,
        },
      }),
    ),
  removeNeighbour: async (crystal: string, nid: string) =>
    done(await api.DELETE("/crystals/{id}/neighbours/{nid}", { params: { path: { id: crystal, nid } } })),
  lookNeighbour: async (crystal: string, nid: string) =>
    data(await api.POST("/crystals/{id}/neighbours/{nid}/look", { params: { path: { id: crystal, nid } } })),
};

export const teamQ = {
  /** The page of a crystal as kept here. */
  about: (crystal: string) =>
    queryOptions({
      queryKey: ["crystal-about", crystal],
      queryFn: async () => data(await api.GET("/crystals/{id}/about", path(crystal))),
    }),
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
  publishPreview: (crystal: string, refs: string[], files?: Record<string, boolean>) =>
    queryOptions({
      queryKey: ["publish-preview", crystal, refs, files ?? null],
      queryFn: () => remoteApi.publishPreview(crystal, refs, files),
      gcTime: 0,
      retry: false,
    }),
};

/** After an exchange, a resend or a disconnect: lists, counts and record marks can change. */
export function refreshTeam(qc: QueryClient) {
  refreshCrystals(qc);
  for (const key of ["sync-records", "review", "review-items", "team", "needs"])
    void qc.invalidateQueries({ queryKey: [key] });
}
