// «Хранить кратко» (net-9): the copy of a cloud crystal leaves this computer; or disconnecting the crystal. What
// happens to the records stands in rows with their numbers, from the service's own plan (GET /crystals/{id}/sync/plan),
// not computed here: how many go, how many return to each personal crystal, how many are not sent and where they move.
// Nothing is removed without this step. Disconnecting leaves the person's own records in the read-only copy: whether to
// bring them home is asked first, as a question of its own, by the same removal; the question of disconnecting follows.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, type SyncPlan, teamQ } from "../../api/queries/team";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Group, Row } from "../settings/Row";
import type { Crystal } from "./state";
import "./i18n/load";
import "./team-dialogs.css";

/** How many records not sent are named; the number says the rest. */
const NAMED = 3;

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
  const leaving = useQuery({ ...teamQ.plan(crystal.id, "disconnect"), enabled: action === "disconnect" });
  // «Оставить в копии»: the own records are not brought home
  const [stay, setStay] = useState(false);
  const homeward = action === "disconnect" && !stay && !!leaving.data?.home;
  const removes = action === "disable" || homeward;
  const removal = useQuery({ ...teamQ.plan(crystal.id, "disable"), enabled: removes });
  const plan = removes ? removal : leaving;
  const p = plan.data;
  const personal = crystals.filter((c) => !c.remote);
  const [into, setInto] = useState(personal.find((c) => c.main)?.id ?? personal[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  const run = async (deed: () => Promise<void>) => {
    setBusy(true);
    setFailure("");
    try {
      await deed();
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const remove = () =>
    run(async () => {
      await remoteApi.sync(crystal.id, {
        action: "disable",
        confirm: true,
        move_to: p?.move_required ? into : null,
      });
      refreshTeam(qc);
      if (homeward) await leaving.refetch();
      else onDone(t("team.sync_off_done", { name: crystal.name }));
    });
  const disconnect = () =>
    run(async () => {
      await remoteApi.disconnect(crystal.id);
      refreshTeam(qc);
      onDone(t("team.disconnected", { name: crystal.name }));
    });
  const leave = () => {
    setFailure("");
    setStay(true);
  };
  // «Отправить»: the exchange, then the numbers again; what the server did not take is said, not left as it was
  const send = () =>
    run(async () => {
      await remoteApi.sync(crystal.id, { action: "now" });
      refreshTeam(qc);
      const left = (await plan.refetch()).data?.unsent_count;
      if (left) setFailure(t("team.off_not_sent", { count: left }));
    });

  const title = homeward
    ? t("team.home_title")
    : removes
      ? t("team.off_title")
      : t("team.disconnect_title", { name: crystal.name });

  return (
    <Window
      title={title}
      label={removes ? `${title} ${crystal.name}` : undefined}
      describedBy={`${ids}-text`}
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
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
          <div id={`${ids}-text`}>
            {removes ? (
              <div className="teamdlg__found">
                <strong>{crystal.name}</strong>
              </div>
            ) : (
              <p>
                {crystal.remote?.sync === false
                  ? t("team.disconnect_brief")
                  : t(p.copy_kept ? "team.disconnect_text" : "team.disconnect_empty")}
              </p>
            )}
          </div>
          <Group>
            {removes && !!p.removed && (
              <Row label={t("team.off_removed")} hint={t("team.off_anchors")}>
                {p.removed}
              </Row>
            )}
            {p.homes?.map((h) => (
              <Row key={h.crystal} label={t("team.off_home", { crystal: h.name })}>
                {h.count}
              </Row>
            ))}
            {!removes && !!p.home && <Row label={t("team.disconnect_own")}>{p.home}</Row>}
            {!!p.unsent_count && (
              <Row label={t(removes ? "team.off_unsent" : "team.disconnect_unsent")} hint={names(t, p)}>
                {p.unsent_count}
                {!p.blocked && (
                  <Button size="sm" variant="secondary" isPending={busy} onPress={() => void send()}>
                    {t("team.off_send")}
                  </Button>
                )}
              </Row>
            )}
            {p.move_required && (
              <Row label={t("team.move_to")}>
                <Select label={t("team.move_to")} value={into} onChange={setInto}>
                  {personal.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Row>
            )}
            {p.blocked && (
              <Row label={t("team.off_blocked")}>
                <Button size="sm" variant="secondary" isPending={busy} onPress={() => void send()}>
                  {t("team.now")}
                </Button>
              </Row>
            )}
          </Group>
          {action === "disable" && <p>{t("team.off_seen")}</p>}
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <WindowFoot>
            <Button size="sm" variant="ghost" onPress={homeward ? leave : onClose} isDisabled={busy}>
              {t(homeward ? "team.home_stay" : "team.cancel")}
            </Button>
            <Button
              size="sm"
              variant={homeward ? "primary" : "danger"}
              isPending={busy}
              isDisabled={!!p.blocked || (p.move_required && !into)}
              onPress={() => void (removes ? remove() : disconnect())}
            >
              {t(homeward ? "team.home_do" : removes ? "team.off_do" : "team.disconnect_do")}
            </Button>
          </WindowFoot>
        </>
      )}
    </Window>
  );
}

/** The records not sent, by name: the first few and the number of the rest. */
function names(t: (key: string, o?: Record<string, unknown>) => string, p: SyncPlan): string {
  const first = p.unsent.slice(0, NAMED).map((u) => u.label || u.ref);
  const rest = p.unsent_count - first.length;
  return [first.join(", "), rest > 0 && t("team.off_more", { count: rest })].filter(Boolean).join(" ");
}
