import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Row, Switch } from "../settings/Row";
import { consentKey, refreshMemory, useProfileConsent } from "./profile";

export function ProfileConsent() {
  const { t } = useTranslation();
  const consent = useProfileConsent();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: async (next: { profile: boolean; epoch: number }) =>
      data(await api.PUT("/catalyst/memory", { body: next })),
    onSuccess: (next) => {
      qc.setQueryData(consentKey, next);
      refreshMemory(qc);
    },
    onError: () => {
      void consent.refetch();
    },
  });
  if (!consent.data) return null;
  return (
    <>
      <Row label={t("memory.profile")} info={t("memory.consent")}>
        <Switch
          label={t("memory.profile")}
          checked={consent.data.profile}
          disabled={save.isPending}
          onChange={(profile) => consent.data && save.mutate({ profile, epoch: consent.data.epoch })}
        />
      </Row>
      {save.error && <p role="alert">{errorText(save.error, t("region.offline"))}</p>}
    </>
  );
}
