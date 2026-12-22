import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";

type Job = components["schemas"]["CatalystJob"];
type Action = "confirm" | "wait" | "cancel";

export function ResourceDecision({ job, refresh }: { job: Job; refresh: () => void }) {
  const { t } = useTranslation();
  const [keys] = useState(() => new Map<string, string>());
  const client = useQueryClient();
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
    onSettled: () => {
      refresh();
      // the crystal stops waiting (or starts thinking) at once, not at its next poll
      void client.invalidateQueries({ queryKey: [CRYSTAL_JOBS] });
    },
  });
  const p = job.proposal;
  if (job.state !== "waiting_user") return null;
  const interrupted = job.steps.filter((step) => step.reason === "unconfirmed_dispatch");
  const actions: Action[] = p ? ["confirm", "wait", "cancel"] : ["cancel"];
  return (
    <div>
      {p ? (
        <p>
          {t("keeper.resource_offer", {
            step: p.step,
            model: p.connection.model ?? p.connection.client,
            account: p.connection.id,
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
          {t(`keeper.resource_${action}`)}
        </button>
      ))}
      {decide.error && <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>}
    </div>
  );
}
