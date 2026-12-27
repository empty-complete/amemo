// «Хранить кратко» (net-9; formerly turning synchronisation off) or disconnecting a cloud crystal: the confirmation says what happens to the local copy
// and to the records not sent — from the service's own plan (GET /crystals/{id}/sync/plan), not computed here — lists
// those records, and asks for a personal crystal when they must move. Nothing is removed without this step.
// Disconnecting leaves the person's own records in the read-only copy: the dialog offers to bring them home first, by
// the same step of «Хранить кратко», and then comes back to the question of disconnecting.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import type { Crystal } from "./state";
import "./i18n/load";
import "./team-dialogs.css";

const SHOWN = 8;

export function LeaveDialog({
  crystal,
  action,
  crystals,
  onClose,
  onDone,
}: {
  crystal: Crystal;
  action: "disable" | "disconnect";
  /** Every crystal of the base: the personal ones are the places for records not sent. */
  crystals: Crystal[];
  onClose: () => void;
  onDone: (status: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const [step, setStep] = useState(action);
  // the records go home on the way to disconnecting
  const homeward = action === "disconnect" && step === "disable";
  const plan = useQuery(teamQ.plan(crystal.id, step));
  const personal = crystals.filter((c) => !c.remote);
  const [into, setInto] = useState(personal.find((c) => c.main)?.id ?? personal[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const p = plan.data;

  const go = async () => {
    setBusy(true);
    setFailure("");
    try {
      if (step === "disable") {
        await remoteApi.sync(crystal.id, {
          action: "disable",
          confirm: true,
          move_to: p?.move_required ? into : null,
        });
        if (homeward) {
          setStep("disconnect");
          setBusy(false);
        } else {
          onDone(t("team.sync_off_done", { name: crystal.name }));
        }
      } else {
        await remoteApi.disconnect(crystal.id);
        onDone(t("team.disconnected", { name: crystal.name }));
      }
      refreshTeam(qc);
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
      setBusy(false);
    }
  };

  const bringHome = () => {
    setFailure("");
    setStep("disable");
  };

  const title = homeward
    ? t("team.home_title")
    : t(step === "disable" ? "team.off_title" : "team.disconnect_title", { name: crystal.name });
  const blocked = p?.blocked
    ? t(p.blocked === "in_flight" ? "team.off_blocked_in_flight" : "team.off_blocked_links")
    : "";
  const brief = crystal.remote?.sync === false;
  const now = async () => {
    setBusy(true);
    setFailure("");
    try {
      await remoteApi.sync(crystal.id, { action: "now" });
      await plan.refetch();
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const unsentLine = p?.unsent_count
    ? t(step === "disable" ? "team.off_unsent" : "team.disconnect_unsent", { count: p.unsent_count })
    : "";

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal teamdlg">
        <Dialog className="modal__in" aria-describedby={`${ids}-text`}>
          <Heading slot="title">{title}</Heading>
          {plan.isPending ? (
            <RegionState state="loading" />
          ) : plan.isError || !p ? (
            <RegionState
              state="error"
              message={errorText(plan.error, t("region.offline"))}
              retry={() => plan.refetch()}
            />
          ) : (
            <>
              <p id={`${ids}-text`} className="teamdlg__muted">
                {step === "disable"
                  ? blocked
                    ? t("team.off_blocked")
                    : t("team.off_text", { count: p.records })
                  : brief
                    ? t("team.disconnect_brief")
                    : t(p.copy_kept ? "team.disconnect_text" : "team.disconnect_empty")}
                {step === "disable" && (
                  // «Хранить кратко» (net-9): one line; the rest behind «i», each a short line
                  <InfoTip label={title}>
                    <span className="teamdlg__lines">
                      <span>{t("team.off_stay")}</span>
                      <span>{t("team.off_seen")}</span>
                      {!homeward && !!p.home && <span>{t("team.off_home", { count: p.home })}</span>}
                      <span>{t("team.off_anchors")}</span>
                    </span>
                  </InfoTip>
                )}
              </p>
              {homeward && !!p.home && <p>{t("team.off_home", { count: p.home })}</p>}
              {step === "disconnect" && !!p.home && (
                <div className="crymerge__target">
                  <span>{t("team.disconnect_own", { count: p.home })}</span>
                  <Button size="sm" variant="secondary" isDisabled={busy} onPress={bringHome}>
                    {t("team.home_do")}
                  </Button>
                </div>
              )}
              {/* the names of the records stay in sight, never in the bubble: a long bubble lay over «Отмена» */}
              {unsentLine && (
                <div className="teamdlg__unsent">
                  <p className={step === "disable" ? "teamdlg__note" : undefined}>{unsentLine}</p>
                  <ul aria-label={unsentLine}>
                    {p.unsent.slice(0, SHOWN).map((u) => (
                      <li key={u.ref}>{u.label || u.ref}</li>
                    ))}
                    {p.unsent_count > SHOWN && (
                      <li className="teamdlg__note">
                        {t("team.off_more", { count: p.unsent_count - SHOWN })}
                      </li>
                    )}
                  </ul>
                </div>
              )}
              {p.move_required && (
                <div className="crymerge__target">
                  <span>{t("team.move_to")}</span>
                  <Select look="pill" label={t("team.move_to")} value={into} onChange={setInto}>
                    {personal.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              {blocked && (
                <p className="crymerge__warn" role="alert">
                  <Icon name="warn" />
                  <span>{blocked}</span>
                  <Button size="sm" variant="ghost" isPending={busy} onPress={() => void now()}>
                    {t("team.now")}
                  </Button>
                </p>
              )}
              {failure && (
                <p className="crymerge__error" role="alert">
                  {failure}
                </p>
              )}
              <div className="crymerge__actions">
                <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
                  {t("team.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant={homeward ? "primary" : "danger"}
                  isPending={busy}
                  isDisabled={!!blocked || (p.move_required && !into)}
                  onPress={() => void go()}
                >
                  {t(homeward ? "team.home_do" : step === "disable" ? "team.off_do" : "team.disconnect_do")}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
