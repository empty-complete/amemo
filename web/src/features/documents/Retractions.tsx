// «Отозванные» (lit-28; spec 5.6, point 9): one line says where the list comes from and one button «Проверить». The
// Retraction Watch list is downloaded on that press and compared on this computer: no DOI leaves it. The answer
// names how many works are retracted and the source of the list. When the list does not come, the line «40 DOI уйдут в
// Crossref.» and the same «Проверить» send the DOIs there (the fallback of spec chapter 17, question 6).
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { Icon } from "../../ui/icons";
import "./i18n/load";
import "./lookup.css";

export function Retractions({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const check = useMutation({
    mutationFn: async (via?: "crossref") =>
      data(await api.POST("/documents/retractions/check", { body: via ? { via } : {} })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["documents"] });
      void client.invalidateQueries({ queryKey: ["document-card"] });
    },
  });
  const done = check.data;
  const err = check.error;
  // the list did not come: the fallback sends the DOIs to Crossref, only on its own press
  const fallback =
    err instanceof ApiError && check.variables !== "crossref" && typeof err.extra.dois === "number"
      ? err.extra.dois
      : 0;
  return (
    <ModalOverlay
      isOpen
      isDismissable={!check.isPending}
      onOpenChange={(open) => !open && onClose()}
      className="modal-overlay"
    >
      <Modal className="modal lookup">
        <Dialog className="modal__in" aria-label={t("docs.retract.do.open")}>
          <Heading slot="title">{t("docs.retract.do.open")}</Heading>
          {done ? (
            <>
              <p className="lookup__line" role="status">
                {t("docs.retract.found", { count: done.retracted.length })}
              </p>
              <p className="lookup__line lookup__miss">
                {t("docs.retract.source", { source: done.source.replace(/^https:\/\//, "") })}
              </p>
            </>
          ) : (
            <p className="lookup__line">{t("docs.retract.list")}</p>
          )}
          {err && (
            <p className="lookup__error" role="alert">
              {err instanceof ApiError && err.code === "lookup_busy"
                ? t("docs.lookup.busy")
                : t("docs.lookup.offline")}
            </p>
          )}
          {!done && fallback > 0 && (
            <p className="lookup__line">{t("docs.retract.selected", { count: fallback })}</p>
          )}
          {!done && (
            <div className="lookup__actions">
              <Button
                size="sm"
                isPending={check.isPending}
                onPress={() => check.mutate(fallback > 0 ? "crossref" : undefined)}
              >
                <Icon name="download" />
                {t("docs.retract.do.check")}
              </Button>
            </div>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
