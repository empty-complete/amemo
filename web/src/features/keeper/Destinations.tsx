import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { Row } from "../settings/Row";

/** Куда идут новые записи владельца, записи подключённых агентов и память Каталиста (план 01). */
export function Destinations({ scope }: { scope: unknown[] }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = ["catalyst-destinations", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/destinations")),
  });
  const crystals = useQuery(q.crystals());
  const save = useMutation({
    mutationFn: async (body: { purpose: "inbox" | "agent_inbox"; crystal: string }) =>
      data(await api.PUT("/catalyst/destinations", { body })),
    onSuccess: (value) => {
      client.setQueryData(key, value);
      void client.invalidateQueries({ queryKey: ["crystals"] });
    },
  });
  const local = (crystals.data?.crystals ?? []).filter((c) => !c.remote);
  // a crystal serves one destination; Catalyst's memory stays in its own crystal (shown, not chosen)
  type Crystal = (typeof local)[number];
  const offered = (c: Crystal) => !c.purpose;
  return (
    <section className="kcard" aria-labelledby="catalyst-destinations">
      <h3 id="catalyst-destinations" className="settings__sub">
        {t("keeper.destinations")}
      </h3>
      {(query.error || save.error) && (
        <p role="alert">{errorText(query.error || save.error, t("chat.offline"))}</p>
      )}
      {query.data?.destinations.map((d) => (
        <Row
          key={d.purpose}
          label={t(`keeper.destination_${d.purpose}`)}
          hint={t(`keeper.destination_${d.purpose}_hint`)}
        >
          {d.purpose === "catalyst" ? (
            <span>{d.name ?? d.crystal}</span>
          ) : (
            <select
              aria-label={t(`keeper.destination_${d.purpose}`)}
              value={d.crystal}
              disabled={save.isPending}
              onChange={(e) =>
                d.purpose !== "catalyst" && save.mutate({ purpose: d.purpose, crystal: e.target.value })
              }
            >
              {!local.some((c) => c.id === d.crystal) && (
                <option value={d.crystal}>{d.name ?? d.crystal}</option>
              )}
              {local
                .filter((c) => c.id === d.crystal || offered(c))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          )}
        </Row>
      ))}
    </section>
  );
}
