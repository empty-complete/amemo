// «Помнить обо мне»: may Catalyst keep conclusions about the person. On the page «Память» and in the first set-up.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Toggle } from "./parts";
import { consentKey, refreshMemory, useProfileConsent } from "./profile";
import { bare } from "./words";
import "./i18n/load";

export function ProfileConsent() {
  const { t } = useTranslation();
  const consent = useProfileConsent();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: async (next: { profile: boolean; epoch: number }) =>
      data(await api.PUT("/catalyst/memory", { body: next })),
    onSuccess: (next) => {
      qc.setQueryData(consentKey, next);
      void refreshMemory(qc);
    },
    onError: () => {
      void consent.refetch();
    },
  });
  if (consent.isError && !consent.data) return null;
  return (
    <Toggle
      label={t("keeper.memory.about")}
      info={t("keeper.memory.about_info")}
      on={save.isPending ? save.variables.profile : consent.data?.profile}
      disabled={save.isPending}
      fault={save.error ? bare(errorText(save.error, t("region.offline"))) : undefined}
      set={(profile) => consent.data && save.mutate({ profile, epoch: consent.data.epoch })}
    />
  );
}
