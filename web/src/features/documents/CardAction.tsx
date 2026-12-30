// The list has one confirmation for both sources. These two planning calls stay on the computer.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault } from "../settings/Row";
import { remark } from "../write/submitQueue";
import { fillChanged, FillNotice, fillPlan, useFillCards } from "./Fill";
import { Lookup, recipientLine } from "./Lookup";
import { CHOICE } from "./useDocuments";

type Props = {
  cards: string[];
  action: "send" | "fill";
  close: () => void;
  done: () => void;
};

export function CardAction({ cards: selection, action, close, done }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [job, setJob] = useState<string>();
  const [accepted, setAccepted] = useState(false);
  const send = action === "send";
  const opened = useFillCards(selection);
  const cards = send ? selection : opened.cards;
  const count = cards.length;
  const cataloguesOnly = !send && count > 40;
  const tooMany = !send && count > CHOICE;
  const plan = useQuery({
    queryKey: ["card-action", cards, cataloguesOnly],
    queryFn: async () => {
      const lookup = data(await api.POST("/documents/lookup", { body: { cards } }));
      const { recipients } = lookup as components["schemas"]["LookupPlan"];
      if (cataloguesOnly) return { recipients, files: 0, plan: undefined };
      return { recipients, ...(await fillPlan(cards)) };
    },
    enabled: !send && !tooMany,
    gcTime: 0,
    staleTime: "static",
  });
  const files = plan.data?.files ?? 0;
  const marker = plan.data?.plan;
  const recipients = plan.data?.recipients ?? [];
  const submit = useMutation({
    mutationFn: async () => {
      if (send) {
        const body = { library: "user", files: "none" as const, records: cards };
        const result = data(await api.POST("/zotero/send", { body }));
        return result.not_sent ? t("zotero.send.not_sent", { count: result.not_sent }) : t("docs.page.sent");
      }
      if (files && !accepted) {
        if (!marker) return;
        data(await api.POST("/documents/fill", { body: { cards, ask: true, plan: marker } }));
        setAccepted(true);
      }
      if (recipients.length) {
        const response = data(await api.POST("/documents/lookup", { body: { cards, search: true } }));
        if (cards.length === 1) {
          const answer = response as components["schemas"]["LookupResults"];
          client.setQueryData(["lookup", answer.job.id], answer);
          setJob(answer.job.id);
          return;
        }
      }
      return files ? t("docs.page.filling", { count: files }) : t("docs.page.looking", { count });
    },
    onSettled: () => {
      for (const key of ["doc-jobs", "document-card", "card-proposals", "documents", "record"])
        void client.invalidateQueries({ queryKey: [key] });
    },
    onSuccess: (text) => {
      if (!text) return;
      remark(text);
      close();
      done();
    },
  });
  if (job)
    return (
      <Lookup
        cards={cards}
        job={job}
        onClose={() => {
          close();
          done();
        }}
      />
    );
  const error = plan.error ?? submit.error;
  const changed = !send && (opened.changed || fillChanged(error, files, marker));
  const empty = plan.isSuccess && !files && !recipients.length;
  return (
    <Window
      title={t(send ? "docs.page.ask_send" : "docs.page.ask_fill", { count })}
      isDismissable={!submit.isPending}
      onOpenChange={(open) => !open && close()}
    >
      {tooMany && <p>{t("docs.at_most", { most: CHOICE })}</p>}
      {cataloguesOnly && !tooMany && <p>{t("docs.page.fill_limit")}</p>}
      {!send && !tooMany && plan.isPending && <RegionState state="loading" />}
      {accepted && <p role="status">{t("docs.page.filling", { count: files })}</p>}
      {!accepted && files > 0 && (
        <p>
          <FillNotice count={files} />
        </p>
      )}
      {recipients.map((r) => (
        <p key={r.to}>{recipientLine(t, r, false)}</p>
      ))}
      {empty && <p>{t(cataloguesOnly ? "docs.lookup.nothing" : "docs.fill.none")}</p>}
      {(changed || error) && (
        <Fault role="alert">
          {changed ? t("docs.fill.changed") : errorText(error, t("region.offline"))}
        </Fault>
      )}
      <WindowFoot>
        <Button size="sm" variant="outline" isDisabled={submit.isPending} onPress={close}>
          {t("docs.page.cancel")}
        </Button>
        <Button
          size="sm"
          isDisabled={!send && (!plan.isSuccess || empty || changed)}
          isPending={submit.isPending}
          onPress={() => submit.mutate()}
        >
          {t(send ? "docs.page.do_send" : accepted ? "docs.page.retry" : "docs.page.do_fill")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
