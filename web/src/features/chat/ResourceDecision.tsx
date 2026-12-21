import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";

type Job = components["schemas"]["CatalystJob"];
type Action = "confirm" | "wait" | "cancel";

export function ResourceDecision({ job, refresh }: { job: Job; refresh: () => void }) {
  const { t } = useTranslation();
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
  if (job.state !== "waiting_user") return null;
  const interrupted = job.steps.filter((step) => step.reason === "unconfirmed_dispatch");
  const actions: Action[] = !p
    ? ["cancel"]
    : p.switch === "provider_refused"
      ? ["confirm", "cancel"]
      : ["confirm", "wait", "cancel"];
  const label = (action: Action) =>
    p?.switch && action !== "cancel" ? t(`keeper.resource_switch_${action}`) : t(`keeper.resource_${action}`);
  return (
    <div>
      {p?.switch ? (
        <>
          <p>{t(`keeper.resource_switch_${p.switch}`)}</p>
          <p className="muted">
            {t("keeper.resource_switch_detail", {
              model: p.connection.model ?? p.connection.client,
              cost: p.connection.cost ?? t("keeper.resource_unknown"),
            })}
          </p>
        </>
      ) : p ? (
        <p>
          {t("keeper.resource_offer", {
            step: p.step,
            model: p.connection.model ?? p.connection.client,
            account: t(`keeper.resource_via_${p.connection.client}`, { defaultValue: p.connection.client }),
            cost: p.connection.cost ?? t("keeper.resource_unknown"),
            expires: new Date(p.expires * 1000).toLocaleTimeString(),
          })}
        </p>
      ) : interrupted.length ? (
        interrupted.map((step) => (
          <p key={step.attempt_id}>
            {t("keeper.resource_interrupted", {
              step: step.step,
              model: step.connection.model ?? step.connection.client,
            })}
          </p>
        ))
      ) : (
        <p>{t("keeper.resource_blocked", { id: job.id })}</p>
      )}
      {actions.map((action) => (
        <button type="button" disabled={decide.isPending} key={action} onClick={() => decide.mutate(action)}>
          {label(action)}
        </button>
      ))}
      {decide.error && <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>}
    </div>
  );
}
