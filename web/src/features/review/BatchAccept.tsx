// «Принять уверенные: N» (спецификация 2026-12-15, раздел 2; план, Р5): перед применением — список названий, после —
// строка с отменой одним действием. Пункты, где Каталист не уверен, и «высокий риск» сюда не попадают.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { BATCH_KEYS, reviewBatchApi } from "../../api/queries/reviewBatch";
import { Icon } from "../../ui/icons";

export type BatchDone = { batch: string; count: number; reason: string };

export function BatchAccept({
  reason,
  crystal,
  folder,
  onClose,
  onDone,
}: {
  reason: string;
  crystal?: string;
  folder?: string;
  onClose: () => void;
  onDone: (done: BatchDone) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["review-batch", reason, crystal ?? null, folder ?? null],
    queryFn: () => reviewBatchApi.preview(reason, crystal, folder),
    gcTime: 0,
  });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const items = list.data?.items ?? [];
  const counts = (["accept", "reject"] as const)
    .map((what) => [what, items.filter((i) => i.recommend === what).length] as const)
    .filter(([, n]) => n)
    .map(([what, n]) => t(`review.batch_${what}`, { n }));
  const apply = async () => {
    setBusy(true);
    setFailure("");
    try {
      const out = await reviewBatchApi.apply(
        items.map((i) => ({ item: i.item, recommendation: i.recommendation })),
        reason,
      );
      for (const k of BATCH_KEYS) void qc.invalidateQueries({ queryKey: [k] });
      onDone({ batch: out.batch, count: out.applied.length, reason });
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
      setBusy(false);
    }
  };
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal rbatch">
        <Dialog className="modal__in" aria-describedby="rbatch-text">
          <Heading slot="title">{t("review.batch_title")}</Heading>
          <p id="rbatch-text" className="muted">
            {t("review.batch_text", { reason: t(`review.r.${reason}`) })}
          </p>
          {/* both counts above the list: the rejected ones stand at its end, out of sight */}
          {counts.length > 1 && <p>{counts.join(" · ")}</p>}
          {list.isPending ? (
            <p className="muted">{t("region.loading")}</p>
          ) : (
            <div className="rbatch__lists">
              {(["accept", "reject"] as const).map((what) => {
                const part = items.filter((i) => i.recommend === what);
                if (!part.length) return null;
                return (
                  <section key={what} aria-label={t(`review.batch_${what}`, { n: part.length })}>
                    <h3 className="rbatch__part">
                      <Icon name={what === "accept" ? "check" : "cross"} size={12} />
                      {t(`review.batch_${what}`, { n: part.length })}
                    </h3>
                    <ul className="rbatch__list">
                      {part.map((i) => (
                        <li key={i.item}>
                          <span className="rbatch__label">{i.label}</span>
                          <span className="muted rbatch__why">{i.why}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
          {failure && (
            <p className="rbatch__error" role="alert">
              {failure}
            </p>
          )}
          <div className="rbatch__actions">
            <Button variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("review.batch_cancel")}
            </Button>
            <Button className="pillbtn" onPress={apply} isDisabled={busy || items.length === 0}>
              {t("review.batch_go", { n: items.length })}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Строка после группового решения: сколько советов применено и «Отменить» одним действием. */
export function BatchUndo({ done, onClose }: { done: BatchDone; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [state, setState] = useState<"done" | "busy" | "undone" | string>("done");
  const undo = async () => {
    setState("busy");
    try {
      const out = await reviewBatchApi.undo(done.batch);
      for (const k of BATCH_KEYS) void qc.invalidateQueries({ queryKey: [k] });
      setState(
        out.skipped.length
          ? t("review.batch_undone_some", { n: out.undone.length, skipped: out.skipped.length })
          : "undone",
      );
    } catch (e) {
      setState(errorText(e, t("region.offline")));
    }
  };
  const text =
    state === "done" || state === "busy"
      ? t("review.batch_done", { n: done.count })
      : state === "undone"
        ? t("review.batch_undone")
        : state;
  return (
    <div className="rbatch-done" role="status">
      <Icon name="check" size={14} />
      <span>{text}</span>
      {(state === "done" || state === "busy") && (
        <button type="button" className="pillbtn" onClick={undo} disabled={state === "busy"}>
          {t("review.undo")}
        </button>
      )}
      <button
        type="button"
        className="iconbtn"
        aria-label={t("review.batch_close")}
        title={t("review.batch_close")}
        onClick={onClose}
      >
        <Icon name="cross" size={12} />
      </button>
    </div>
  );
}
