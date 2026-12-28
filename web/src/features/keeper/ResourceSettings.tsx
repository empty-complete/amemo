import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Fold } from "../../ui/Fold";
import { dayText, formatDate, usd } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import { asks } from "../chat/jobState";
import { ResourceDecision } from "../chat/ResourceDecision";
import { Row, Switch } from "../settings/Row";
import { intoView } from "../settings/turn";

type Update = components["schemas"]["CatalystSettingsUpdate"];
// OpenCode is listed by the service but runs no Catalyst step
const RUNNABLE = (client: string) => client !== "opencode";
const numbers = ["runs", "cost", "tokens", "calls", "chat_reserve", "parallel"] as const;
const primary = ["cost", "runs"] as const;
const secondary = ["tokens", "calls", "chat_reserve", "parallel"] as const;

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

export function ResourceSettings({ scope, usage }: { scope: unknown[]; usage?: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const key = ["catalyst-resources", ...scope];
  const query = useQuery({ queryKey: key, queryFn: async () => data(await api.GET("/catalyst/settings")) });
  const orderItems = useRef(new Map<string, HTMLLIElement>());
  const save = useMutation({
    mutationFn: async (body: Update) => data(await api.PUT("/catalyst/settings", { body })),
    onSuccess: (value, body) => {
      client.setQueryData(key, value);
      // the open talk shows its questions, or takes them away, at once
      if (body.followups != null)
        for (const talk of ["owner-chat", "dialogue-history"])
          void client.invalidateQueries({ queryKey: [talk] });
    },
  });
  const pending = useQuery({
    queryKey: ["catalyst-decisions", ...scope],
    queryFn: async () => data(await api.GET("/catalyst/jobs")),
    refetchInterval: 10000,
  });
  const jobs = (pending.data?.jobs ?? []).filter(asks);
  const current = query.data;
  const trial = "__TAURI__" in window && current?.usage ? localTrial(current.usage, navigator) : null;
  // a number field; money is in dollars on the screen and in cents in the settings
  const numberRow = (name: (typeof numbers)[number]) => {
    if (!current) return null;
    const money = name === "cost";
    const shown = money ? current[name] / 100 : current[name];
    return (
      <Row key={name} label={t(`keeper.resource_${name}`)}>
        <input
          key={current[name]}
          type="number"
          className="fld num"
          aria-label={t(`keeper.resource_${name}`)}
          min={name === "parallel" ? 1 : 0}
          max={name === "parallel" ? 4 : money ? 10_000_000_000 : 1_000_000_000_000}
          step={money ? 0.01 : 1}
          required
          disabled={save.isPending}
          defaultValue={shown}
          onBlur={(e) => {
            const input = e.currentTarget;
            if (!input.reportValidity()) return;
            const value = money ? Math.round(input.valueAsNumber * 100) : input.valueAsNumber;
            if (value !== current[name]) save.mutate({ [name]: value });
          }}
        />
      </Row>
    );
  };
  return (
    <>
      <section className="kcard" aria-labelledby="job-resources">
        <h3
          id="job-resources"
          className="settings__sub"
          ref={usage && current?.usage.length === 0 ? intoView : undefined}
        >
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
            <Row label={t("keeper.resource_followups")}>
              <Switch
                label={t("keeper.resource_followups")}
                checked={current.followups ?? true}
                disabled={save.isPending}
                onChange={(followups) => save.mutate({ followups })}
              />
            </Row>
            <Row label={t("keeper.resource_mode")}>
              <Select
                label={t("keeper.resource_mode")}
                value={current.mode}
                disabled={save.isPending}
                onChange={(mode) => save.mutate({ mode: mode as Update["mode"] })}
              >
                {(["economy", "balanced", "quality"] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(`keeper.resource_${m}`)}
                  </option>
                ))}
              </Select>
            </Row>
            {/* what a person decides stays in sight: the daily money and the runs of the own subscription */}
            {primary.map((name) => numberRow(name))}
            <Fold summary={t("keeper.resource_more")} className="kcard__more" defaultOpen={usage}>
              {current.tariff.stale && (
                <p className="muted" role="status">
                  {t("keeper.resource_tariff_stale", {
                    checked: formatDate(current.tariff.checked, i18n.language),
                  })}
                </p>
              )}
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
                              data-tip={t("keeper.resource_order_up", { name })}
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
                    <Select
                      label={t(`search.writerRole.${role}`, { defaultValue: role })}
                      value={String(selected)}
                      disabled={save.isPending}
                      onChange={(value) => {
                        const roles = { ...current.roles };
                        const choice = options[Number(value)];
                        if (choice) roles[role] = choice;
                        else delete roles[role];
                        save.mutate({ roles });
                      }}
                    >
                      <option value="-1">{t("keeper.resource_inherit")}</option>
                      {options.map((c, i) => (
                        <option value={String(i)} key={[c.id, c.client, c.model, c.effort].join("/")}>
                          {[
                            t(`dialogue.resource.via_${c.client}`, { defaultValue: c.client }),
                            c.model,
                            c.effort && t(`keeper.effort_level.${c.effort}`, { defaultValue: c.effort }),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </option>
                      ))}
                    </Select>
                  </Row>
                );
              })}
              {secondary.map((name) => numberRow(name))}
              {current.usage.length > 0 && (
                <>
                  <h4 className="kcard__subhead" ref={usage ? intoView : undefined}>
                    {t("keeper.resource_report")}
                  </h4>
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
                        ? usd(row.cost, i18n.language)
                        : row.cost_ceiling != null
                          ? t("keeper.resource_ceiling", { cost: usd(row.cost_ceiling, i18n.language) })
                          : t("keeper.resource_unsettled")}
                      {row.accepted_fraction != null &&
                        t("keeper.resource_accepted", { percent: Math.round(row.accepted_fraction * 100) })}
                    </Row>
                  ))}
                  {trial && <p className="muted">{t("keeper.resource_trial", trial)}</p>}
                </>
              )}
            </Fold>
          </>
        )}
      </section>
      {jobs.length > 0 && (
        <section className="kcard kcard--jobs" aria-labelledby="job-decisions">
          <h3 id="job-decisions" className="settings__sub">
            {t("keeper.resource_jobs")}
          </h3>
          {jobs.map((job) => (
            <ResourceDecision
              key={job.id}
              job={job}
              showModel
              title={[
                // a command («/deep_revision») is no title: the job's kind names it
                (job.message && !job.message.startsWith("/") ? job.message : null) ||
                  t(`dialogue.job_kind.${job.intent}`, { defaultValue: t("dialogue.job_kind.chat") }),
                job.created &&
                  dayText(job.created * 1000, i18n.language, {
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
                  .querySelector("#job-decisions")
                  ?.closest("section")
                  ?.querySelector("fieldset.resource-decision") ?? document.getElementById("job-resources")
              }
            />
          ))}
        </section>
      )}
    </>
  );
}
