import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import { ResourceDecision } from "../chat/ResourceDecision";
import { Row, Switch } from "../settings/Row";

type Update = components["schemas"]["CatalystSettingsUpdate"];
// OpenCode is listed by the service but runs no Catalyst step
const RUNNABLE = (client: string) => client !== "opencode";
const numbers = ["runs", "cost", "tokens", "calls", "chat_reserve", "parallel"] as const;

type Usage = components["schemas"]["CatalystSettings"]["usage"][number];

// WebView reports coarse device hints. They can justify suggesting a small
// trial, never a compatibility claim, a provider change, or a download.
export function localTrial(
  usage: Pick<Usage, "role" | "completed" | "cost">[],
  device: { hardwareConcurrency?: number; deviceMemory?: number },
) {
  const { hardwareConcurrency: threads, deviceMemory: memory } = device;
  if (
    !threads ||
    !memory ||
    !Number.isFinite(memory) ||
    !Number.isInteger(threads) ||
    threads < 4 ||
    memory < 8
  )
    return null;
  const repeated = usage.some((row) => row.role === "librarian" && row.completed >= 2 && (row.cost ?? 0) > 0);
  return repeated ? { threads, memory } : null;
}

export function ResourceSettings({ scope }: { scope: unknown[] }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const key = ["catalyst-resources", ...scope];
  const query = useQuery({ queryKey: key, queryFn: async () => data(await api.GET("/catalyst/settings")) });
  const orderItems = useRef(new Map<string, HTMLLIElement>());
  const save = useMutation({
    mutationFn: async (body: Update) => data(await api.PUT("/catalyst/settings", { body })),
    onSuccess: (value) => client.setQueryData(key, value),
  });
  const pending = useQuery({
    queryKey: ["catalyst-decisions", ...scope],
    queryFn: async () => data(await api.GET("/catalyst/jobs")),
    refetchInterval: 10000,
  });
  const current = query.data;
  const trial = "__TAURI__" in window && current?.usage ? localTrial(current.usage, navigator) : null;
  return (
    <section className="kcard" aria-labelledby="job-resources">
      <h3 id="job-resources" className="settings__sub">
        {t("keeper.resources")}
      </h3>
      {(query.error || save.error || pending.error) && (
        <p role="alert">{errorText(query.error || save.error || pending.error, t("chat.offline"))}</p>
      )}
      {current && (
        <>
          <Row label={t("keeper.resource_enabled")} info={t("keeper.resource_enabled_info")}>
            <Switch
              label={t("keeper.resource_enabled")}
              checked={current.enabled}
              disabled={save.isPending}
              onChange={(enabled) => save.mutate({ enabled })}
            />
          </Row>
          {current.tariff.stale && (
            <p className="muted" role="status">
              {t("keeper.resource_tariff_stale", { checked: current.tariff.checked })}
            </p>
          )}
          <Row label={t("keeper.resource_mode")}>
            <select
              aria-label={t("keeper.resource_mode")}
              value={current.mode}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ mode: e.target.value as Update["mode"] })}
            >
              {(["economy", "balanced", "quality"] as const).map((m) => (
                <option key={m} value={m}>
                  {t(`keeper.resource_${m}`)}
                </option>
              ))}
            </select>
          </Row>
          {/* the owner's order of connections: the first free one that can do a step runs it */}
          <Row label={t("keeper.resource_order")} info={t("keeper.resource_order_info")}>
            <ol className="kcard__order">
              {current.order
                .filter((c) => RUNNABLE(c))
                .map((client, i, shown) => {
                  const name = t(`dialogue.resource.via_${client}`, { defaultValue: client });
                  return (
                    <li
                      key={client}
                      tabIndex={-1}
                      ref={(el) => {
                        if (el) orderItems.current.set(client, el);
                        else orderItems.current.delete(client);
                      }}
                    >
                      {name}
                      {i > 0 && (
                        <button
                          type="button"
                          className="chat-textbtn"
                          aria-label={t("keeper.resource_order_up", { name })}
                          title={t("keeper.resource_order_up", { name })}
                          aria-disabled={save.isPending}
                          onClick={() => {
                            if (save.isPending) return;
                            // swap with the connection shown above; one that cannot run keeps its place
                            const above = shown[i - 1] as string;
                            const order = current.order.map((c) =>
                              c === client ? above : c === above ? client : c,
                            );
                            save.mutate(
                              { order },
                              {
                                onSuccess: () =>
                                  requestAnimationFrame(() => {
                                    const item = orderItems.current.get(client);
                                    (item?.querySelector("button") ?? item)?.focus();
                                  }),
                              },
                            );
                          }}
                        >
                          <Icon name="sendUp" />
                        </button>
                      )}
                    </li>
                  );
                })}
            </ol>
          </Row>
          {Object.entries(current.choices).map(([role, options]) => {
            if (options.every((c) => c.client === "local")) return null;
            const assignment = current.roles[role];
            const exact = options.findIndex(
              (c) =>
                assignment &&
                c.id === assignment.id &&
                c.client === assignment.client &&
                c.model === assignment.model &&
                c.effort === assignment.effort,
            );
            // the exact choice wins (two Claude Code models); a sign-in whose model changed since follows by its
            // client, as the service does
            const selected =
              exact >= 0 || !(assignment?.client === "claude-code" || assignment?.client === "codex")
                ? exact
                : options.findIndex((c) => c.client === assignment.client);
            return (
              <Row key={role} label={t(`search.writerRole.${role}`, { defaultValue: role })}>
                <select
                  aria-label={t(`search.writerRole.${role}`, { defaultValue: role })}
                  value={selected}
                  disabled={save.isPending}
                  onChange={(e) => {
                    const roles = { ...current.roles };
                    const choice = options[Number(e.target.value)];
                    if (choice) roles[role] = choice;
                    else delete roles[role];
                    save.mutate({ roles });
                  }}
                >
                  <option value={-1}>{t("keeper.resource_inherit")}</option>
                  {options.map((c, i) => (
                    <option value={i} key={[c.id, c.client, c.model, c.effort].join("/")}>
                      {[
                        t(`dialogue.resource.via_${c.client}`, { defaultValue: c.client }),
                        c.model,
                        c.effort && t(`keeper.effort_level.${c.effort}`, { defaultValue: c.effort }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </option>
                  ))}
                </select>
              </Row>
            );
          })}
          {numbers.map((name) => (
            <Row key={name} label={t(`keeper.resource_${name}`)}>
              <input
                key={current[name]}
                type="number"
                className="fld num"
                aria-label={t(`keeper.resource_${name}`)}
                min={name === "parallel" ? 1 : 0}
                max={name === "parallel" ? 4 : 1_000_000_000_000}
                step={1}
                required
                disabled={save.isPending}
                defaultValue={current[name]}
                onBlur={(e) => {
                  const input = e.currentTarget;
                  if (!input.reportValidity()) return;
                  if (input.valueAsNumber !== current[name]) save.mutate({ [name]: input.valueAsNumber });
                }}
              />
            </Row>
          ))}
          {current.usage.length > 0 && (
            <details>
              <summary>{t("keeper.resource_report")}</summary>
              <p className="muted">{t("keeper.resource_meaning")}</p>
              {current.usage.map((row) => (
                <Row
                  key={row.role}
                  label={t(`search.writerRole.${row.role}`, { defaultValue: row.role })}
                  hint={[
                    t("keeper.resource_counts", row),
                    row.calls != null && row.tokens != null ? t("keeper.resource_measured", row) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  {row.cost != null
                    ? `$${(row.cost / 100).toFixed(2)}`
                    : row.cost_ceiling != null
                      ? t("keeper.resource_ceiling", { amount: (row.cost_ceiling / 100).toFixed(2) })
                      : t("keeper.resource_unsettled")}
                  {row.accepted_fraction != null &&
                    t("keeper.resource_accepted", { percent: Math.round(row.accepted_fraction * 100) })}
                </Row>
              ))}
              {trial && <p className="muted">{t("keeper.resource_trial", trial)}</p>}
            </details>
          )}
        </>
      )}
      {pending.data?.jobs.map((job) => (
        <ResourceDecision
          key={job.id}
          job={job}
          title={[
            // a command («/deep_revision») is no title: the job's kind names it
            (job.message && !job.message.startsWith("/") ? job.message : null) ||
              t(`dialogue.job_kind.${job.intent}`, { defaultValue: t("dialogue.job_kind.chat") }),
            job.created &&
              new Date(job.created * 1000).toLocaleString(i18n.language, {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              }),
          ]
            .filter(Boolean)
            .join(" · ")}
          refresh={() => void pending.refetch()}
          after={() =>
            document
              .querySelector("#job-resources")
              ?.closest("section")
              ?.querySelector("fieldset.resource-decision") ?? document.getElementById("job-resources")
          }
        />
      ))}
    </section>
  );
}
