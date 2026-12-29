// The status bar reads the switch before the pages with the dialogue texts are loaded.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { type Connections, useConnections } from "../chat/api";

type Schemas = components["schemas"];
export type Spending = Schemas["CatalystSettings"];
export type Connection = Schemas["CatalystConnection"];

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
