// «Убрать копию»: the copy of a cloud crystal leaves this computer; or disconnecting the crystal. Every number is from
// the service's own plan (GET /crystals/{id}/sync/plan), not computed here. Records the server does not have are asked
// about first, as a question of its own: «Сначала отправить 3 записи?». What could not go is said in red with where it
// stays: nothing is lost, the service moves it to a personal crystal or leaves it in the read-only copy.
// Disconnecting leaves the person's own records in the copy unless the tick brings them home first.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { Check } from "../../ui/Check";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Group, Row } from "../settings/Row";
import { type Crystal, linkState, STOPPED } from "./state";
import "./i18n/load";
import "./team-dialogs.css";

const noServer = (e: unknown) =>
  e instanceof ApiError && (e.code === "unreachable" || e.code === "needs_connection");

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
  const off = action === "disable";
  const leaving = useQuery({ ...teamQ.plan(crystal.id, "disconnect"), enabled: !off });
  // the removal of the copy: the deed itself, or what the tick does before disconnecting
  const removal = useQuery({ ...teamQ.plan(crystal.id, "disable"), enabled: off || !!leaving.data?.home });
  const plan = off ? removal : leaving;
  const p = plan.data;
  const own = !off && removal.data && !removal.data.blocked ? (leaving.data?.home ?? 0) : 0;
  const [keep, setKeep] = useState(false);
  const removes = off || (keep && own > 0);
  const personal = crystals.filter((c) => !c.remote);
  const [into, setInto] = useState(personal.find((c) => c.main)?.id ?? personal[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // the exchange was asked for and did not end the matter; or it found no server
  const [tried, setTried] = useState(false);
  const [lost, setLost] = useState(false);

  const state = crystal.remote ? linkState(crystal.remote) : "off";
  const offline = lost || state === "offline";
  const count = p?.unsent_count ?? 0;
  const first = !tried && !offline && !STOPPED.includes(state) && count > 0;
  // sent records wait for the answer: until the exchange ends the copy cannot go
  const waits = !first && off && !!p?.blocked;
  const unsent = removes ? (removal.data?.unsent_count ?? 0) : count;

  const send = async () => {
    setBusy(true);
    setFailure("");
    let refused: unknown = null;
    try {
      await remoteApi.sync(crystal.id, { action: "now" });
    } catch (e) {
      refused = e;
    }
    refreshTeam(qc);
    const left = (await plan.refetch()).data;
    if (!off && removal.data) await removal.refetch();
    setLost(noServer(refused));
    // records left behind are told by the question itself; why an exchange does not end is told here
    if (refused && left?.blocked) setFailure(errorText(refused, t("region.offline")));
    setTried(true);
    setBusy(false);
  };
  const leave = async () => {
    setBusy(true);
    setFailure("");
    try {
      if (removes)
        await remoteApi.sync(crystal.id, {
          action: "disable",
          confirm: true,
          move_to: removal.data?.move_required ? into : null,
        });
      if (!off) await remoteApi.disconnect(crystal.id);
      refreshTeam(qc);
      onDone(t(off ? "team.sync_off_done" : "team.disconnected", { name: crystal.name }));
    } catch (e) {
      // the own records may be home already: the next press only disconnects
      refreshTeam(qc);
      await plan.refetch();
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };

  const title = first
    ? t("team.off_first", { count })
    : t(off ? "team.off_title" : "team.disconnect_title", { name: crystal.name });
  const text = first
    ? t("team.off_first_text", { count })
    : waits
      ? t("team.off_blocked")
      : off
        ? unsent
          ? ""
          : t("team.off_text")
        : !removes && p?.copy_kept
          ? t("team.disconnect_copy")
          : t(removes || count ? "team.disconnect_return" : "team.disconnect_text");
  const where = personal.find((c) => c.id === into)?.name ?? "";
  const stays = t(removes ? "team.off_moves" : "team.off_stays", { count: unsent, crystal: where });
  const red = offline ? t("team.off_offline", { what: stays }) : stays;
  const left = !first && !waits && unsent > 0 ? red : "";

  return (
    <Window
      title={title}
      label={off || first ? `${title} ${crystal.name}` : undefined}
      describedBy={`${ids}-text`}
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
      {plan.isPending || removal.isLoading ? (
        <RegionState state="loading" />
      ) : plan.isError || !p ? (
        <RegionState
          state="error"
          message={errorText(plan.error, t("region.offline"))}
          retry={() => plan.refetch()}
        />
      ) : (
        <>
          {text && <p id={`${ids}-text`}>{text}</p>}
          {!first && own > 0 && (
            <Check checked={keep} onChange={setKeep} disabled={busy}>
              {t("team.disconnect_keep", { count: own })}
            </Check>
          )}
          {!first && !off && removes && !!removal.data?.removed && (
            <p className="teamdlg__muted">{t("team.disconnect_rest")}</p>
          )}
          {left && removes && personal.length > 1 && (
            <Group>
              <Row label={t("team.move_to")}>
                <Select label={t("team.move_to")} value={into} onChange={setInto}>
                  {personal.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Row>
            </Group>
          )}
          {(left || failure) && (
            <p id={text ? undefined : `${ids}-text`} className="crymerge__error" role="alert">
              {[left, failure].filter(Boolean).join(" ")}
            </p>
          )}
          <WindowFoot>
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("team.cancel")}
            </Button>
            {first || waits ? (
              <Button key="send" size="sm" variant="primary" isPending={busy} onPress={() => void send()}>
                {t(first ? "team.off_send" : "team.now")}
              </Button>
            ) : (
              <Button
                key="leave"
                size="sm"
                variant="danger"
                isPending={busy}
                isDisabled={removes && unsent > 0 && !into}
                onPress={() => void leave()}
              >
                {t(off ? "team.off_do" : "team.disconnect_do")}
              </Button>
            )}
          </WindowFoot>
        </>
      )}
    </Window>
  );
}
