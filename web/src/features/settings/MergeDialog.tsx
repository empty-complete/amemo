// Merge one crystal into another (Figma N-06): every record moves with its links, the crystal leaves the list. One
// window with a plain warning — records are not lost, so no typed confirmation.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { crystalApi, refreshCrystals } from "../../api/queries/crystals";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import type { Crystal } from "../crystals/choice";
import "../write/write.css";

export function MergeDialog({
  from,
  crystals,
  onClose,
  onMerged,
}: {
  from: Crystal;
  /** Every crystal in the switcher's order. */
  crystals: Crystal[];
  onClose: () => void;
  /** The line for the section: what was merged where and how many records moved. */
  onMerged: (status: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // a cloud crystal takes records only by publishing: it is no merge target
  const others = crystals.filter((c) => c.id !== from.id && !c.remote);
  const [into, setInto] = useState(others.find((c) => c.main)?.id ?? others[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const target = others.find((c) => c.id === into);
  const merge = async () => {
    if (!target) return;
    setBusy(true);
    setFailure("");
    try {
      const done = await crystalApi.merge(from.id, target.id);
      refreshCrystals(qc);
      onMerged(t("crystals.merged", { from: from.name, into: done.into.name, count: done.atoms }));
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
      <Modal className="modal crymerge">
        <Dialog className="modal__in" aria-describedby="crymerge-text">
          <Heading slot="title">{t("crystals.merge_title", { name: from.name })}</Heading>
          <p id="crymerge-text" className="crymerge__text">
            {t("crystals.merge_text", { name: from.name, count: from.atoms })}
          </p>
          <div className="crymerge__target">
            <span id="crymerge-into">{t("crystals.merge_into")}</span>
            <Select look="pill" label={t("crystals.merge_into")} value={into} onChange={setInto}>
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
          <p className="crymerge__warn">
            <Icon name="warn" />
            <span>{t("crystals.merge_warn")}</span>
          </p>
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("crystals.cancel")}
            </Button>
            <Button size="sm" isPending={busy} isDisabled={!target} onPress={() => void merge()}>
              {t("crystals.merge_do", { count: from.atoms, into: target?.name ?? "" })}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
