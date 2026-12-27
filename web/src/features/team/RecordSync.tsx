// A record of a team crystal on its page: its state when it is not ordinary (not sent, waits for the server, not
// accepted with the server's reason, went apart — compared on the screen «Версии» —, not on the server) with what the person can do, and what writing it
// allows now (a reader writes nothing; without the server, records the server knows do not change).
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { Icon } from "../../ui/icons";
import { MoveCrystalDialog } from "../crystals/MoveCrystalDialog";
import { RecordMark, recordTip } from "./marks";
import { RawDetails } from "./RawDetails";
import { type Remote, useRemoteOf, writeGate } from "./state";
import { readable, teamError } from "./words";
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

/** The sentence that says why a change cannot be made now. */
export function gateText(t: (k: string) => string, why: string | null): string {
  return why && why !== "reader" ? t(`team.record.${why}`) : "";
}

export function RecordSyncBanner({
  recordRef,
  label,
  crystal,
  remote,
  rec,
  why,
  onEdit,
  onCompare,
}: {
  recordRef: string;
  label: string;
  crystal: { id: string; name: string };
  remote: Remote | null;
  rec: ReturnType<typeof useRecordTeam>["rec"];
  /** Why changes cannot be made now (gate), or null. */
  why: string | null;
  onEdit: () => void;
  /** «Сравнить» of a record that went apart: the screen «Версии». */
  onCompare: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [moving, setMoving] = useState(false);
  const [status, setStatus] = useState("");
  if (!remote || (!rec && !why) || why === "reader") return null;

  const run = async (body: Parameters<typeof remoteApi.sync>[1], done: string) => {
    setBusy(true);
    setFailure("");
    try {
      await remoteApi.sync(crystal.id, body);
      setStatus(done);
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };

  return (
    <div className="recsync" data-state={rec?.state ?? why ?? undefined}>
      {rec && (
        <p className="recsync__line">
          {/* rejected: the red icon only, the sentence after it says what happened */}
          <RecordMark rec={rec} compact={rec.state === "rejected"} />
          <span className="recsync__text">
            {rec.state !== "rejected"
              ? recordTip(t, rec)
              : rec.reason && !readable(rec.reason)
                ? t("team.record.rejected_plain")
                : t("team.record.rejected_text", {
                    reason: rec.reason || t("team.record.rejected_no_reason"),
                  })}
          </span>
          {rec.state === "rejected" && <RawDetails text={rec.reason} />}
        </p>
      )}
      {why && why !== "reader" && (
        <p className="recsync__line recsync__why">
          <Icon name={why === "revoked" ? "lock" : why === "detached" ? "unlink" : "cloudOff"} />
          <span className="recsync__text">{gateText(t, why)}</span>
        </p>
      )}
      {rec && (
        <div className="recsync__acts">
          {rec.state === "rejected" && (
            <>
              <Button size="sm" variant="ghost" onPress={onEdit}>
                <Icon name="pencil" />
                {t("team.record.edit_resend")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                isPending={busy}
                onPress={() => void run({ action: "resend", refs: [recordRef] }, t("team.synced"))}
              >
                <Icon name="upload" />
                {t("team.record.resend")}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setMoving(true)}>
                <Icon name="moveTo" />
                {t("team.record.move_personal")}
              </Button>
            </>
          )}
          {rec.state === "diverged" && (
            <Button size="sm" variant="ghost" onPress={onCompare}>
              <Icon name="merge" />
              {t("team.record.compare")}
            </Button>
          )}
          {rec.state === "lost" && (
            <Button
              size="sm"
              variant="ghost"
              isPending={busy}
              onPress={() => void run({ action: "resend_lost" }, t("team.do.resent"))}
            >
              <Icon name="upload" />
              {t("team.record.resend")}
            </Button>
          )}
        </div>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <span role="status" className={status ? "recsync__status" : "sr-only"}>
        {status}
      </span>
      {moving && (
        <MoveCrystalDialog
          records={[{ ref: recordRef, label, crystal }]}
          count={1}
          refs={[recordRef]}
          onClose={() => {
            setMoving(false);
            refreshTeam(qc);
          }}
        />
      )}
    </div>
  );
}
