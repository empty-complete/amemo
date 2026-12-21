import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import "./catalyst-ui.css";

type Change = components["schemas"]["CatalystPolicyChange"];
const modes = ["deny", "read", "service"] as const;
const priorities = ["auto", "low", "normal", "high"] as const;

export function CrystalPolicy({ scope }: { scope: unknown[] }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = ["catalyst-policy", ...scope];
  const query = useQuery({ queryKey: key, queryFn: async () => data(await api.GET("/catalyst/policy")) });
  const save = useMutation({
    mutationFn: async (body: Change) => data(await api.PUT("/catalyst/policy", { body })),
    onSuccess: (value) => {
      client.setQueryData(key, value);
      void client.resetQueries({ queryKey: ["catalyst-personal-memory"] });
      void client.resetQueries({ queryKey: ["thought-suggestions"] });
      void client.resetQueries({ queryKey: ["chat-starters"] });
      void client.resetQueries({ queryKey: ["owner-chat", ...scope] });
    },
    onError: () => void query.refetch(),
  });
  const policy = query.data;
  return (
    <section className="kcard cat-ui" aria-labelledby="crystal-policy">
      <h3 id="crystal-policy" className="settings__sub">
        {t("crystalPolicy.title")}
      </h3>
      {(query.error || save.error) && (
        <p role="alert">{errorText(query.error ?? save.error, t("chat.offline"))}</p>
      )}
      {query.isPending && <p role="status">{t("region.loading")}</p>}
      {policy?.crystals.map(({ crystal, name, mode, priority, server }) => (
        <fieldset key={crystal} disabled={save.isPending || server === "deny"}>
          <legend>{name}</legend>
          <label>
            {t("crystalPolicy.mode")}
            <select
              value={mode}
              onChange={(e) =>
                save.mutate({
                  version: policy.version,
                  crystal,
                  mode: e.target.value as Change["mode"],
                  priority,
                })
              }
            >
              {modes.map((value) => (
                <option key={value} value={value}>
                  {t(`crystalPolicy.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("crystalPolicy.priority")}
            <select
              value={priority}
              onChange={(e) =>
                save.mutate({
                  version: policy.version,
                  crystal,
                  mode,
                  priority: e.target.value as Change["priority"],
                })
              }
            >
              {priorities.map((value) => (
                <option key={value} value={value}>
                  {t(`crystalPolicy.${value}`)}
                </option>
              ))}
            </select>
          </label>
          {server !== "service" && (
            <span>
              {t("crystalPolicy.server")} · {t(`crystalPolicy.${server}`)}
            </span>
          )}
        </fieldset>
      ))}
    </section>
  );
}
