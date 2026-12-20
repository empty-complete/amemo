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
      if (!offer) return;
      const key = [job.id, job.version, offer.id, action].join("/");
      const actionKey = keys.get(key) ?? crypto.randomUUID();
      keys.set(key, actionKey);
      return data(
        await api.POST("/catalyst/jobs/{id}/actions", {
          params: { path: { id: job.id } },
          body: { action, action_key: actionKey, expected_version: job.version, proposal_id: offer.id },
        }),
      );
    },
    onSettled: refresh,
  });
  const p = job.proposal;
  if (job.state !== "waiting_user" || !p) return null;
  return (
    <div>
      <p>
        {t("keeper.resource_offer", {
          step: p.step,
          model: p.connection.model ?? p.connection.client,
          account: p.connection.id,
          cost: p.connection.cost ?? t("keeper.resource_unknown"),
          expires: new Date(p.expires * 1000).toLocaleTimeString(),
        })}
      </p>
      {(["confirm", "wait", "cancel"] as const).map((action) => (
        <button type="button" disabled={decide.isPending} key={action} onClick={() => decide.mutate(action)}>
          {t(`keeper.resource_${action}`)}
        </button>
      ))}
      {decide.error && <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>}
    </div>
  );
}
