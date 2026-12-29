// A record of a team crystal on its page: what its server refused, with the reason, or does not have any more, and what
// the person can do about it; and what writing it allows now (a reader writes nothing; without the server, records the
// server knows do not change). Every other state of the exchange passes by itself and is told in the lists.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, stayed, teamQ } from "../../api/queries/team";
import { Leaving } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { MoveCrystalDialog } from "../crystals/MoveCrystalDialog";
import { RecordMark, recordTip, separateReason } from "./marks";
import { useRemoteOf, writeGate } from "./state";
import { teamError } from "./words";
import "./team.css";

/** The team side of a record: its crystal's remote, its own state, and what writing allows now. */
export function useRecordTeam(ref: string, crystalId: string | null | undefined) {
  const { remote } = useRemoteOf(crystalId);
  const records = useQuery({ ...teamQ.records(crystalId ?? ""), enabled: !!remote?.sync && !!crystalId });
  const rec = records.data?.records.find((r) => r.ref === ref) ?? null;
  const gate = writeGate(remote);
  // a record the server does not know yet changes here without the server (unless it was sent and waits)
  const local = rec?.state === "unsent" || rec?.state === "rejected";
  const change = remote ? (gate.change === "needs_server" && local ? null : gate.change) : null;
  return { remote, rec, read: gate.read, change };
}

export function RecordSyncBanner({
  recordRef,
  crystal,
  rec,
  onEdit,
}: {
  recordRef: string;
  crystal: { id: string; name: string };
  rec: ReturnType<typeof useRecordTeam>["rec"];
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [moving, setMoving] = useState(false);
  const [status, setStatus] = useState("");
  if (rec?.state !== "rejected" && rec?.state !== "lost") return null;
  const refused = rec.state === "rejected";
  const reason = separateReason(rec);

  const resend = async () => {
    setBusy(true);
    setFailure("");
    try {
      if (refused) {
        await remoteApi.sync(crystal.id, { action: "resend", refs: [recordRef] });
        setStatus(t("team.synced"));
      } else {
        const answer = await remoteApi.sync(crystal.id, { action: "resend_lost" });
        setStatus(t(stayed(answer).includes(recordRef) ? "team.do.stayed" : "team.do.resent"));
      }
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };

  return (
    <div className="recsync" data-state={rec.state}>
      <p className="recsync__line">
        <RecordMark rec={rec} />
        <span className="recsync__text">{recordTip(t, rec)}</span>
      </p>
      {reason && (
        <p className="recsync__reason" dir="auto">
          {reason}
        </p>
      )}
      <div className="recsync__acts">
        {refused ? (
          <>
            <Button size="sm" isDisabled={busy} onPress={onEdit}>
              {t("team.record.fix")}
            </Button>
            <More
              deeds={[
                { id: "resend", label: t("team.record.resend"), disabled: busy, run: () => void resend() },
                {
                  id: "move",
                  label: t("team.record.move_personal"),
                  disabled: busy,
                  run: () => setMoving(true),
                },
              ]}
            />
          </>
        ) : (
          <Button size="sm" isPending={busy} onPress={() => void resend()}>
            {t("team.record.resend")}
          </Button>
        )}
      </div>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <span role="status" className={status ? "recsync__status" : "sr-only"}>
        {status}
      </span>
      <Leaving>
        {moving && (
          <MoveCrystalDialog
            records={[{ crystal }]}
            count={1}
            refs={[recordRef]}
            onClose={() => {
              setMoving(false);
              refreshTeam(qc);
            }}
          />
        )}
      </Leaving>
    </div>
  );
}
