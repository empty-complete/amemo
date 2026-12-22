import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import "./ResourceDecision.css";
import "./dialogue-i18n/CatalystTexts";
import { when } from "./jobState";

type Job = components["schemas"]["CatalystJob"];
type Action = "confirm" | "wait" | "cancel";

/** A step by its role's name (or the team's own label), never its code. */
export function stepName(
  t: (key: string, o?: Record<string, unknown>) => string,
  s: { role: string; label?: string },
) {
  return s.label && s.label !== s.role ? s.label : t(`search.writerRole.${s.role}`, { defaultValue: s.role });
}

/** One question per job: continue on the paid key or wait for the subscription; and the wait itself, with the time
 *  of the next try. The free answer and the paid one are separate buttons, apart from each other. `title` names the
 *  job when several are listed together (Settings). */
export function ResourceDecision({ job, refresh, title }: { job: Job; refresh: () => void; title?: string }) {
  const { t, i18n } = useTranslation();
  const [keys] = useState(() => new Map<string, string>());
  const decide = useMutation({
    mutationFn: async ({ action }: { action: Action; version: number }) => {
      const offer = job.proposal;
      if (!offer && action !== "cancel") return;
      const key = [job.id, job.version, offer?.id, action].join("/");
      const actionKey = keys.get(key) ?? crypto.randomUUID();
      keys.set(key, actionKey);
      return data(
        await api.POST("/catalyst/jobs/{id}/actions", {
          params: { path: { id: job.id } },
          body: {
            action,
            action_key: actionKey,
            expected_version: job.version,
            ...(offer ? { proposal_id: offer.id } : {}),
          },
        }),
      );
    },
    onSettled: refresh,
  });
  const p = job.proposal;
  const waiting = job.state === "waiting_budget" && p?.waiting ? p.waiting : null;
  if (job.state !== "waiting_user" && !waiting) return null;
  const interrupted = job.steps.filter((step) => step.reason === "unconfirmed_dispatch");
  // the key is offered while it can still change something: not after the person already chose it for this job
  const paid = (p?.clients ?? []).length > 0 && job.switch !== "paid";
  const actions: Action[] = !p
    ? ["cancel"]
    : waiting
      ? paid
        ? ["confirm", "cancel"]
        : ["cancel"]
      : p.switch === "independent_review"
        ? ["confirm", "cancel"]
        : ["wait", "confirm", "cancel"];
  const names = (p?.clients ?? [])
    .map((c) => t(`dialogue.resource.via_${c}`, { defaultValue: c }))
    .join(", ");
  const soon = !p?.retry || p.retry * 1000 <= Date.now();
  const at = p?.retry && !soon ? when(t, i18n.language, p.retry) : "";
  const heading = !waiting
    ? null
    : p?.late
      ? p.retry
        ? t("dialogue.resource.switch_late", {
            date: new Date(p.retry * 1000).toLocaleDateString(i18n.language, {
              day: "numeric",
              month: "long",
            }),
          })
        : t("dialogue.resource.switch_late_unknown")
      : waiting === "retry"
        ? t(soon ? "dialogue.resource.switch_retry_soon" : "dialogue.resource.switch_retry", { when: at })
        : p?.switch === "runs_limit"
          ? t(soon ? "dialogue.resource.switch_runs_soon" : "dialogue.resource.switch_runs_waiting", {
              when: at,
            })
          : t(soon ? "dialogue.resource.switch_waiting_soon" : "dialogue.resource.switch_waiting", {
              when: at,
            });
  const name = title ?? t("dialogue.resource.question");
  return (
    <fieldset className="resource-decision" aria-label={name}>
      {title && <p className="resource-decision__job">{title}</p>}
      {heading ? (
        <p>{heading}</p>
      ) : p ? (
        <p>{t(`dialogue.resource.switch_${p.switch}`, { clients: names })}</p>
      ) : interrupted.length ? (
        interrupted.map((step) => (
          <p key={step.attempt_id}>
            {t("dialogue.resource.interrupted", {
              step: stepName(t, step),
              model: step.connection.model ?? step.connection.client,
            })}
          </p>
        ))
      ) : (
        <p>{t("dialogue.resource.blocked")}</p>
      )}
      {p && paid && (
        <p className="muted">
          {p.cost == null
            ? t("dialogue.resource.switch_detail_unknown", { clients: names })
            : t("dialogue.resource.switch_detail", { clients: names, cost: p.cost })}
        </p>
      )}
      <div className="resource-decision__acts">
        {actions.map((action) => (
          <Button
            key={action}
            size="sm"
            variant={action === "wait" ? "secondary" : action === "confirm" ? "outline" : "ghost"}
            isDisabled={decide.isPending}
            onPress={() => decide.mutate({ action, version: job.version })}
          >
            {action === "wait" && <Icon name="clock" />}
            {t(p && action !== "cancel" ? `dialogue.resource.switch_${action}` : "dialogue.resource.cancel")}
          </Button>
        ))}
      </div>
      {/* an answer refused for an older version of the job says nothing once the job has moved on */}
      {decide.error && decide.variables?.version === job.version && (
        <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>
      )}
    </fieldset>
  );
}
