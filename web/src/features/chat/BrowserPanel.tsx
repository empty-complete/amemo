import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import "../keeper/catalyst-ui.css";

type Policy = components["schemas"]["BrowserPolicy"];
export function BrowserSettings({ scope }: { scope: unknown[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ["research-browser", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/research/browser")),
  });
  const update = useMutation({
    mutationFn: async (body: Policy) => data(await api.PUT("/catalyst/research/browser", { body })),
    onSuccess: (value) => {
      qc.setQueryData(key, value);
      setHost("");
    },
    onError: () => void query.refetch(),
  });
  const [host, setHost] = useState("");
  const [rule, setRule] = useState<"allowed" | "denied">("denied");
  const p = query.data;
  return (
    <section className="kcard cat-ui">
      <h3>{t("research.browser")}</h3>
      {p && (
        <fieldset disabled={update.isPending}>
          <label>
            <input
              type="checkbox"
              checked={p.enabled}
              onChange={(e) => update.mutate({ ...p, enabled: e.target.checked })}
            />
            {t("research.enable")}
          </label>
          <p className="muted">{t("research.domain_policy")}</p>
          <table>
            <tbody>
              {(["allowed", "denied"] as const).flatMap((k) =>
                p[k].map((h) => (
                  <tr key={k + h}>
                    <td>{h}</td>
                    <td>{t("research." + k)}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() => update.mutate({ ...p, [k]: p[k].filter((v) => v !== h) })}
                      >
                        {t("research.remove")}
                      </button>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
          <label>
            {t("research.domain")}
            <input value={host} onChange={(e) => setHost(e.target.value)} />
          </label>
          <select
            aria-label={t("research.rule")}
            value={rule}
            onChange={(e) => setRule(e.target.value === "allowed" ? "allowed" : "denied")}
          >
            <option value="denied">{t("research.denied")}</option>
            <option value="allowed">{t("research.allowed")}</option>
          </select>
          <button
            type="button"
            disabled={!host.trim()}
            onClick={() => update.mutate({ ...p, [rule]: [...p[rule], host.trim()] })}
          >
            {t("research.add")}
          </button>
        </fieldset>
      )}
      {(query.error || update.error) && (
        <p role="alert">{errorText(query.error ?? update.error, t("chat.offline"))}</p>
      )}
    </section>
  );
}

export type Citation = {
  url?: string;
  text?: string;
  quote?: string;
  title?: string;
  author?: string;
  object?: string;
  page?: number;
  version?: number;
};
export function BrowserPanel({ items }: { items: Citation[] }) {
  const { t } = useTranslation();
  return (
    <aside aria-label={t("research.sources")}>
      {items.map((item, i) => (
        <div key={item.url ?? item.object ?? i}>
          {item.title && <strong>{item.title}</strong>} {item.author}
          {item.url && (
            <p>
              <code>{item.url}</code>
            </p>
          )}
          {item.object && (
            <p>
              {item.object} · v{item.version} · {item.page}
            </p>
          )}
          <q>{item.quote ?? item.text}</q>
        </div>
      ))}
    </aside>
  );
}
