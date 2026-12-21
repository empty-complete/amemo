import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Row } from "../settings/Row";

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
    <section className="kcard" aria-labelledby="crystal-policy">
      <h3 id="crystal-policy" className="settings__sub">
        {t("crystalPolicy.title")}
      </h3>
      {(query.error || save.error) && (
        <p role="alert">{errorText(query.error ?? save.error, t("chat.offline"))}</p>
      )}
      {query.isPending && <p role="status">{t("region.loading")}</p>}
      {policy?.crystals.map(({ crystal, name, mode, priority, server }) => {
        const off = save.isPending || server === "deny";
        return (
          <Row
            key={crystal}
            label={name}
            hint={
              server !== "service"
                ? `${t("crystalPolicy.server")} · ${t(`crystalPolicy.${server}`)}`
                : undefined
            }
          >
            <select
              aria-label={`${name} · ${t("crystalPolicy.mode")}`}
              value={mode}
              disabled={off}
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
            <select
              aria-label={`${name} · ${t("crystalPolicy.priority")}`}
              title={t("crystalPolicy.priority")}
              value={priority}
              disabled={off}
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
          </Row>
        );
      })}
    </section>
  );
}
