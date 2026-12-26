// «Отправить мою версию» (spec «Версии одной записи», «Что уходит на сервер»): what changes for others, what else
// leaves or is named, and exactly the previewed text goes: the click carries the digest of what was shown.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { refreshVersions, versionsApi, versionsQ } from "../../api/queries/versions";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { DiffFields } from "../review/DiffFields";
import { fromServiceChanges } from "../review/diff";
import { OutgoingFields, OutgoingFile } from "../team/Outgoing";
import { versionError } from "./words";
import "./i18n/load";
import "./versions.css";

/** All the personal records the text names: the list carries at most 50; mentions_total (newer services) counts all. */
const mentionsTotal = (p: { mentions: unknown[]; mentions_total?: number | null }) =>
  Math.max(p.mentions_total ?? 0, p.mentions.length);

export function SendVersion({
  recordRef,
  label = "",
  crystal,
  head,
  onClose,
  onDone,
  onMerge,
}: {
  recordRef: string;
  label?: string;
  crystal: { id: string; name: string };
  head: string;
  onClose: () => void;
  onDone?: (status: string) => void;
  /** Places both sides changed are open: sending waits for the merge, which this opens. */
  onMerge?: () => void;
}) {
  const version = { recordRef, crystal, head };
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const seen = useQuery(versionsQ.sendPreview(version.recordRef, version.crystal.id));
  const p = seen.data;
  const send = async () => {
    if (!p) return;
    setBusy(true);
    setFailure("");
    try {
      // the click carries the digest of what was shown: another text is refused and nothing leaves
      await versionsApi.send(version.recordRef, version.crystal.id, p.digest, version.head);
      refreshVersions(qc, version.recordRef);
      onDone?.(t("versions.done.sent"));
      onClose();
    } catch (e) {
      setFailure(versionError(e, t));
      setBusy(false);
      // the record may have a new revision: read it again, so the next click carries the new head
      refreshVersions(qc, version.recordRef);
      void seen.refetch();
    }
  };
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal vsenddlg">
        <Dialog className="modal__in" aria-describedby={`${ids}-text`}>
          <Heading slot="title">{t("versions.send.title")}</Heading>
          {label && <p className="vsend__record">{label}</p>}
          {seen.isPending ? (
            <RegionState state="loading" />
          ) : seen.isError || !p ? (
            <RegionState state="error" message={versionError(seen.error, t)} retry={() => seen.refetch()} />
          ) : (
            <div id={`${ids}-text`} className="vsend">
              <h3 className="vsend__h">{t("versions.send.changes")}</h3>
              {p.changes.length ? (
                <DiffFields changes={fromServiceChanges(p.changes)} />
              ) : (
                <p className="vsend__note">{t("versions.send.no_changes")}</p>
              )}
              {/* exactly the text that leaves, printed in full as in the publish window */}
              <Fold summary={t("versions.send.text")} className="teamout__fold">
                <OutgoingFields body={p.body as Record<string, unknown>} />
              </Fold>
              {p.new_tags.length > 0 && (
                <p className="vsend__note">
                  {t("versions.send.new_tags", { tags: p.new_tags.map((x) => `#${x}`).join(", ") })}
                </p>
              )}
              {p.files.length > 0 && (
                <div className="vsend__files">
                  <span className="vsend__note">{t("versions.send.files_title")}</span>
                  <ul>
                    {p.files.map((f) => (
                      <li key={f.object}>
                        <OutgoingFile f={f} className="vsend__url" />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {mentionsTotal(p) > 0 && (
                <p className="crymerge__warn">
                  <Icon name="warn" />
                  <span>
                    {t("versions.send.mentions", { names: p.mentions.map((m) => m.label).join(", ") })}
                    {mentionsTotal(p) > p.mentions.length &&
                      ` ${t("versions.send.mentions_more", { count: mentionsTotal(p) - p.mentions.length })}`}
                  </span>
                </p>
              )}
              {p.blocked ? (
                <p className="crymerge__warn" role="status">
                  <Icon name="lock" />
                  <span>{t(`versions.send.blocked.${p.blocked}`)}</span>
                  {(p.blocked as string) === "places_open" && onMerge && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        onClose();
                        onMerge();
                      }}
                    >
                      {t("versions.act.merge")}
                    </Button>
                  )}
                </p>
              ) : (
                <>
                  {/* with files the list «Уйдут файлы:» above already says what leaves */}
                  {!p.files.length && <p className="vsend__note">{t("versions.send.only_text")}</p>}
                  {p.parent_proven === false && (
                    <p className="crymerge__warn">
                      <Icon name="warn" />
                      <span>{t("versions.send.unproven")}</span>
                    </p>
                  )}
                  <p className="crymerge__warn">
                    <Icon name="warn" />
                    <span>{t("versions.send.seen_by", { crystal: p.crystal.name })}</span>
                  </p>
                </>
              )}
            </div>
          )}
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("versions.cancel")}
            </Button>
            <Button size="sm" isPending={busy} isDisabled={!p || !!p.blocked} onPress={() => void send()}>
              <Icon name="upload" />
              {t("versions.send.do")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
