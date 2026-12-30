// The plan's "files" counts cards with a file. Only the second press sends text to the model (lit-20).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Window, WindowFoot } from "../../ui/Window";
import "./i18n/load";
import "./lookup.css";

export function FillNotice({ count }: { count: number }) {
  const { t } = useTranslation();
  if (!count) return <>{t("docs.fill.none")}</>;
  return (
    <>
      <span>{count === 1 ? t("docs.fill.one") : t("docs.fill.many", { count })}</span>{" "}
      {t("docs.fill.pages")} {t("docs.fill.partial")} {t("docs.fill.empty")}
    </>
  );
}

export function Fill({ cards, onClose }: { cards: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const plan = useQuery({
    queryKey: ["fill-plan", cards],
    queryFn: async () => data(await api.POST("/documents/fill", { body: { cards } })) as { files: number },
    staleTime: 0,
    gcTime: 0,
  });
  const ask = useMutation({
    mutationFn: async () => data(await api.POST("/documents/fill", { body: { cards, ask: true } })),
    onSuccess: () => {
      // the open card reads its fields from ["record"] (documents-pages-4)
      for (const key of [["documents"], ["document-card"], ["doc-jobs"], ["card-proposals"], ["record"]])
        void client.invalidateQueries({ queryKey: key });
      onClose();
    },
  });
  const files = plan.data?.files ?? 0;
  return (
    <Window
      title={t("docs.fill.title")}
      isDismissable={!ask.isPending}
      onOpenChange={(open) => !open && onClose()}
    >
      {plan.isSuccess && (
        <p className="lookup__line">
          <FillNotice count={files} />
        </p>
      )}
      {(plan.error ?? ask.error) && (
        <p className="lookup__error" role="alert">
          {errorText(plan.error ?? ask.error, t("chat.offline"))}
        </p>
      )}
      <WindowFoot>
        <Button
          size="sm"
          isDisabled={!files || plan.isFetching}
          isPending={ask.isPending}
          onPress={() => ask.mutate()}
        >
          {t("docs.fill.do.ask")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
