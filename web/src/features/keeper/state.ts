// What the pages of «Каталист» read and change besides his connections (api.ts) and his memory (profile.ts): how he
// spends, his helpers, the sites he may read, what the work took and what it brought.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { type Connections, useConnections } from "../chat/api";
import "../chat/dialogue-i18n/CatalystTexts";

type Schemas = components["schemas"];
export type Spending = Schemas["CatalystSettings"];
export type Connection = Schemas["CatalystConnection"];
export type Team = Schemas["TeamState"];
export type Helper = Schemas["CatalystTeamRole"];
/** What of a helper is kept on this computer alone. */
export type LocalPatch = Schemas["TeamLocalChange"];
export type Sites = Schemas["BrowserPolicy"];
export type Spent = Schemas["CatalystUsage"];
export type Pass = Schemas["MaintenancePass"];

/** The choices the service keeps for answers, connections and money: GET and PUT /catalyst/settings. */
export function useSpending(read = true) {
  const qc = useQueryClient();
  const { scope, owner, key: agents } = useConnections();
  const key = ["catalyst-resources", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/settings")),
    enabled: read && owner,
    retry: false,
  });
  const save = useMutation({
    // one after another: each answer is the whole of the settings, an older one must not come last
    scope: { id: "catalyst-settings" },
    mutationFn: async (body: Schemas["CatalystSettingsUpdate"]) =>
      data(await api.PUT("/catalyst/settings", { body })),
    onSuccess: (now, sent) => {
      qc.setQueryData(key, now);
      if (sent.enabled !== undefined)
        qc.setQueryData<Connections>(agents, (old) => old && { ...old, catalyst_enabled: now.enabled });
      if (sent.followups === undefined) return;
      void qc.invalidateQueries({ queryKey: ["owner-chat"] });
      void qc.invalidateQueries({ queryKey: ["dialogue-history"] });
    },
  });
  /** Gives a helper that came with amemo a connection of its own; none — it works as Catalyst does. */
  const assign = (role: string, connection?: Connection) => {
    const roles = { ...qc.getQueryData<Spending>(key)?.roles };
    if (connection) roles[role] = connection;
    else delete roles[role];
    return save.mutateAsync({ roles });
  };
  return { query, save, assign };
}

type Draft<T> = T extends unknown ? Omit<T, "generation"> : never;
/** One change of the helpers or of the style of the answers. */
export type TeamDraft = Draft<Schemas["TeamChange"]>;

/** The length and the language of his answers belong to the style that is chosen when their turn comes: the change before
 * may have given him another one. */
function ofStyle(draft: TeamDraft, style: string): TeamDraft {
  if (draft.action === "style") return { ...draft, data: { ...draft.data, base: style } };
  if (draft.action === "select") return { ...draft, data: { ...draft.data, style } };
  return draft;
}

/** His helpers and the style of his answers. The service first says what a change comes to and then takes it: the
 * person pressed once, so both go one after another. */
export function useTeam() {
  const qc = useQueryClient();
  const { scope, owner } = useConnections();
  const key = ["catalyst-team", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/team")),
    enabled: owner,
    retry: false,
  });
  const change = useMutation({
    // each change names the state the one before it left, so two of them never run together
    scope: { id: "catalyst-team" },
    mutationFn: async (draft: TeamDraft) => {
      const { generation = -1, style = "" } = qc.getQueryData<Team>(key) ?? {};
      const body = { generation, ...ofStyle(draft, style) };
      const offer = data(await api.POST("/catalyst/team/preview", { body }));
      const { id, fingerprint } = offer;
      const next = data(await api.POST("/catalyst/team/apply", { body: { id, fingerprint, confirm: true } }));
      qc.setQueryData(key, next);
      return next;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dialogue-mentions"] }),
    // somebody else has changed them meanwhile: the next press starts from what is there now
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });
  return { query, change };
}

/** The length of his answers is a trait of the style that is chosen. */
export const lengthOf = (team?: Team) => team?.styles.find((s) => s.id === team.style)?.detail;

/** Which sites he may read. */
export function useSites() {
  const qc = useQueryClient();
  const { scope, owner } = useConnections();
  const key = ["research-browser", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/research/browser")),
    enabled: owner,
    retry: false,
  });
  const save = useMutation({
    scope: { id: "research-browser" },
    mutationFn: async (part: Partial<Pick<Sites, "enabled" | "allowed" | "denied">>) => {
      const { enabled, allowed, denied, generation } = qc.getQueryData<Sites>(key) as Sites;
      const body = { enabled, allowed, denied, generation, ...part };
      const next = data(await api.PUT("/catalyst/research/browser", { body }));
      qc.setQueryData(key, next);
      return next;
    },
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });
  return { query, save };
}

/** What his work took in 7 days and how much of a limit that was. */
export function useSpent() {
  const qc = useQueryClient();
  const { scope, owner } = useConnections();
  const key = ["catalyst-usage", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/usage")),
    enabled: owner,
    staleTime: 60_000,
    retry: false,
  });
  const erase = useMutation({
    mutationFn: async () => data(await api.DELETE("/catalyst/usage")),
    onSuccess: (now) => qc.setQueryData(key, now),
  });
  return { query, erase };
}

/** The runs of the background work, the newest first. last — when the last one ended: a new one is read at once. */
export function usePasses(last?: string | null) {
  const { scope, owner } = useConnections();
  return useQuery({
    queryKey: ["catalyst-passes", ...scope, last ?? null],
    queryFn: async () => data(await api.GET("/maintenance/passes")).items,
    enabled: owner,
    placeholderData: (before) => before,
    retry: false,
  });
}
