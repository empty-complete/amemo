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
 *  of the next try. The free answer and the paid one are separate buttons, apart from each other. */
export function ResourceDecision({ job, refresh }: { job: Job; refresh: () => void }) {
  const { t, i18n } = useTranslation();
  const [keys] = useState(() => new Map<string, string>());
  const decide = useMutation({
    mutationFn: async (action: Action) => {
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
  const paid = (p?.clients ?? []).length > 0;
  const actions: Action[] = !p
    ? ["cancel"]
    : waiting
      ? paid
        ? ["confirm", "cancel"]
        : ["cancel"]
      : ["wait", "confirm", "cancel"];
  const names = (p?.clients ?? [])
    .map((c) => t(`dialogue.resource.via_${c}`, { defaultValue: c }))
    .join(", ");
  const time = p?.retry
    ? new Date(p.retry * 1000).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })
    : "";
  return (
    <fieldset className="resource-decision" aria-label={t("dialogue.resource.question")}>
      {waiting ? (
        <p>
          {t(waiting === "retry" ? "dialogue.resource.switch_retry" : "dialogue.resource.switch_waiting", {
            time,
          })}
        </p>
      ) : p ? (
        <p>{t(`dialogue.resource.switch_${p.switch}`)}</p>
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
            onPress={() => decide.mutate(action)}
          >
            {action === "wait" && <Icon name="clock" />}
            {t(p && action !== "cancel" ? `dialogue.resource.switch_${action}` : "dialogue.resource.cancel")}
          </Button>
        ))}
      </div>
      {decide.error && <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>}
    </fieldset>
  );
}
