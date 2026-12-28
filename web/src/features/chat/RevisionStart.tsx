// The question before a check of the base: which records, for how long and — only with a paid key — for how much
// money at most. In the talk after /deep_revision, and in a finished report after «Проверить снова».
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Check } from "../../ui/Check";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { usd } from "../../ui/format";
import { Acts, Card } from "./Card";
import { followJob } from "./results";
import type { RevisionOffer } from "./revision";
import { useCatalystSession } from "./session";

export function RevisionStart({
  owner,
  thread,
  first,
  again,
  onStart,
  onCancel,
}: {
  owner: string;
  thread: string | null;
  first: RevisionOffer;
  /** The same records with the other way to read them: everything again, or only what changed. */
  again: (mode: RevisionOffer["mode"]) => Promise<RevisionOffer>;
  onStart: (thread: string, report: string) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const session = useCatalystSession();
  const [offer, setOffer] = useState(first);
  const read = useMutation({ mutationFn: again, onSuccess: setOffer });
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
  const busy = read.isPending || start.isPending;
  const error = start.error ?? read.error;
  return (
    <Card title={title} label={title}>
      <p>
        {[
          t("records.count", { count: offer.atoms }),
          offer.days && t("dialogue.revision_days", { count: offer.days }),
        ]
          .filter(Boolean)
          .join(", ")}
      </p>
      {session === false && <p className="muted">{t("dialogue.no_session")}</p>}
      <Check
        checked={(read.isPending ? read.variables : offer.mode) === "full"}
        disabled={busy}
        onChange={(on) => read.mutate(on ? "full" : "incremental")}
      >
        {t("dialogue.revision_again")}
      </Check>
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      <Acts>
        <Button size="sm" isDisabled={busy} onPress={() => start.mutate()}>
          {offer.max_cost > 0
            ? t("dialogue.up_to", { act: t("dialogue.begin"), cost: usd(offer.max_cost, i18n.language) })
            : t("dialogue.begin")}
        </Button>
        <Button size="sm" variant="ghost" isDisabled={start.isPending} onPress={onCancel}>
          {t("chat.cancel")}
        </Button>
      </Acts>
    </Card>
  );
}
