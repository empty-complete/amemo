import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import "../keeper/catalyst-ui.css";
import { Check } from "../../ui/Check";
import { Select } from "../../ui/Select";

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
    mutationFn: async (body: Policy) =>
      data(await api.PUT("/catalyst/research/browser", { body })),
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
          <Check
            checked={p.enabled}
            onChange={(enabled) => update.mutate({ ...p, enabled })}
          >
            {t("research.enable")}
          </Check>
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
                        onClick={() =>
                          update.mutate({
                            ...p,
                            [k]: p[k].filter((v) => v !== h),
                          })
                        }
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
          <Select
            label={t("research.rule")}
            value={rule}
            disabled={update.isPending}
            onChange={(value) =>
              setRule(value === "allowed" ? "allowed" : "denied")
            }
          >
            <option value="denied">{t("research.denied")}</option>
            <option value="allowed">{t("research.allowed")}</option>
          </Select>
          <button
            type="button"
            disabled={!host.trim()}
            onClick={() =>
              update.mutate({ ...p, [rule]: [...p[rule], host.trim()] })
            }
          >
            {t("research.add")}
          </button>
        </fieldset>
      )}
      {(query.error || update.error) && (
        <p role="alert">
          {errorText(query.error ?? update.error, t("chat.offline"))}
        </p>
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
/** The sources a research read: each one a link (title, else the quote, else the address) with its author; a quote
 *  below when it differs from the title. Addresses and document ids are not shown as text. */
export function BrowserPanel({ items }: { items: Citation[] }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <aside aria-label={t("research.sources")} className="cat-cites">
      <ul>
        {items.map((item, i) => {
          const name =
            item.title ||
            item.text ||
            item.quote ||
            host(item.url) ||
            t("research.sources");
          const quote = item.quote && item.quote !== name ? item.quote : null;
          return (
            <li key={item.url ?? item.object ?? i}>
              {item.url ? (
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="chat-source"
                >
                  {name}
                </a>
              ) : (
                <span>{name}</span>
              )}
              {(item.author || item.page != null) && (
                <span className="muted">
                  {[
                    item.author,
                    item.page != null
                      ? t("research.page", { page: item.page })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {quote && <q className="muted">{quote}</q>}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

function host(url?: string) {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
