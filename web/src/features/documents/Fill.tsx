// «Каталист» (lit-20; spec 5.6): before the press one line says that the first pages go to the model, then one
// button «Спросить». Nothing goes out before it. One card is asked at once: empty fields are filled with the origin
// AI, the rest comes as proposals on the card. A set is a job with a count and «Стоп» in the job bar.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import "./i18n/load";
import "./lookup.css";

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
    <ModalOverlay
      isOpen
      isDismissable={!ask.isPending}
      onOpenChange={(open) => !open && onClose()}
      className="modal-overlay"
    >
      <Modal className="modal lookup">
        <Dialog className="modal__in" aria-label={t("docs.fill.do.catalyst")}>
          <Heading slot="title">{t("docs.fill.do.catalyst")}</Heading>
          {plan.isSuccess && (
            <p className="lookup__line">
              {files === 1 && cards.length === 1 ? t("docs.fill.one") : t("docs.fill.many", { count: files })}
            </p>
          )}
          {(plan.error ?? ask.error) && (
            <p className="lookup__error" role="alert">
              {errorText(plan.error ?? ask.error, t("chat.offline"))}
            </p>
          )}
          <div className="lookup__actions">
            <Button
              size="sm"
              isDisabled={!files || plan.isFetching}
              isPending={ask.isPending}
              onPress={() => ask.mutate()}
            >
              <Icon name="agent" />
              {t("docs.fill.do.ask")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
