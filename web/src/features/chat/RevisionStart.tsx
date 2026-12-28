// The question before a check of the base: which records, for how long and — only with a paid key — for how much
// money at most. In the talk when the person asks for one, and in a finished report after «Проверить снова».
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { Card, Choice } from "./Card";
import type { RevisionOffer } from "./jobState";
import { followJob } from "./results";

export function RevisionStart({
  owner,
  thread,
  first: offer,
  onStart,
  onCancel,
}: {
  owner: string;
  thread: string | null;
  first: RevisionOffer;
  onStart: (thread: string, report: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const start = useMutation({
    // a Catalyst request: the crystal thinks while it is sent, then follows the job it queued
    mutationKey: ["keeper-work", "dialogue", owner],
    mutationFn: async () =>
      data(
        await api.POST("/catalyst/dialogue", {
          body: {
            intent: "deep_revision",
            thread,
            client_key: offer.report,
            context: {
              message: "/deep_revision",
              scope: offer.scope,
              sources: [],
              confirm: true,
              report: offer.report,
            },
          },
        }),
      ),
    onSuccess: (started) => {
      followJob(owner, started, offer.crystal_names.join(", ") || t("dialogue.job_kind.deep_revision"));
      onStart(started.thread, offer.report);
    },
  });
  // the question waits for the person; once Start is pressed it no longer does
  useCrystalAttention(!start.isPending);
  const names = offer.crystal_names;
  const title = offer.scope.atoms
    ? t("dialogue.revision_ask_records")
    : names.length === 1
      ? t("dialogue.revision_ask", { name: names[0] })
      : t("dialogue.revision_ask_many", { names: names.join(", ") });
  const { isPending: busy, error } = start;
  return (
    <Card title={title} label={title} busy={busy} onNo={onCancel}>
      <p>
        {[
          t("records.count", { count: offer.atoms }),
          offer.days && t("dialogue.revision_days", { count: offer.days }),
        ]
          .filter(Boolean)
          .join(", ")}
      </p>
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      <Choice yes={t("dialogue.begin")} cost={offer.max_cost} busy={busy} onYes={() => start.mutate()} />
    </Card>
  );
}
