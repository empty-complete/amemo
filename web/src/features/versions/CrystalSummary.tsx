// The summary of a cloud crystal against my records (screen 3 of the spec): after the first exchange in the connect
// dialog, later in the crystal's row in Settings. Nothing was replaced, and the person is not asked record by
// record: «Обновить» the records I did not change, «Объединить» those that differ only in tags and other sets,
// «Показать» opens Records with the filter «Версии». Every bulk action carries the stamp of the numbers shown and
// has one undo.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { teamQ } from "../../api/queries/team";
import {
  type CrystalVersionsRun,
  refreshVersions,
  type VersionsRow,
  versionsApi,
  versionsQ,
} from "../../api/queries/versions";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { recordPath } from "../records/RecordList";
import { codeOf, versionError } from "./words";
import "./i18n/load";
import "./versions.css";

type Row = { key: keyof Counts; action?: "update" | "merge_sets" | "pair_equal"; show?: VersionsRow };
type Counts = {
  same: number;
  newer: number;
  mine_newer: number;
  sets_only: number;
  look: number;
  kept: number;
  equal: number;
};

const ROWS: Row[] = [
  { key: "same" },
  { key: "newer", action: "update" },
  { key: "mine_newer", show: "mine_newer" },
  { key: "sets_only", action: "merge_sets" },
  { key: "look", show: "look" },
  { key: "kept", show: "kept" },
  { key: "equal", action: "pair_equal" },
];

type Place = {
  crystal: { id: string; name: string };
  /** connect — the last step of the connect dialog; row — the crystal's row in Settings (one line, «Открыть»). */
  place: "connect" | "row";
};

export function CrystalSummary(props: Place) {
  return (
    <>
      <Summary {...props} />
      <NotSent crystal={props.crystal} />
    </>
  );
}

/** Records the server refused (a lost record sent again included, sync.resend_lost «failed»): one line with the
 * number and «Показать», which lists them; each record page offers sending it again. Nothing when there are none or
 * the crystal is not connected here. */
function NotSent({ crystal }: { crystal: { id: string; name: string } }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const q = useQuery({ ...teamQ.records(crystal.id), retry: false });
  const refused = (q.data?.records ?? []).filter((r) => r.state === "rejected");
  if (!refused.length) return null;
  return (
    <div className="vsum vsum--row vsum--unsent">
      <p>{t("versions.summary.unsent", { count: refused.length })}</p>
      {!open ? (
        <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
          {t("versions.summary.show")}
        </Button>
      ) : (
        <ul className="vsum__unsent" aria-label={t("versions.summary.unsent", { count: refused.length })}>
          {refused.map((r) => (
            <li key={r.ref}>
              <Link className="navlink" {...recordPath(r.ref)}>
                {r.label || r.ref}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Summary({ crystal, place }: Place) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(place === "connect");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [last, setLast] = useState<CrystalVersionsRun | null>(null);
  // while a bulk action runs, its progress is read again
  const s = useQuery({
    ...versionsQ.crystal(crystal.id),
    refetchInterval: (query) => (query.state.data?.running ? 1500 : false),
  });
  const d = s.data;
  const running = d?.running ?? null;

  if (s.isPending) return place === "connect" ? <RegionState state="loading" /> : null;
  if (s.isError || !d) {
    // an old service or no versions here: the connect dialog keeps its own words, the row shows nothing
    if (codeOf(s.error) === "not_ready" || place === "row") return null;
    return <RegionState state="error" message={versionError(s.error, t)} retry={() => s.refetch()} />;
  }
  const c = d.counts;
  const asks = c.newer + c.mine_newer + c.sets_only + c.look + c.equal;
  if (!d.shared && !c.equal) return null;
  // «Потом» closes it for good in the dialog; Settings keeps a line
  if (place === "connect" && d.later) return null;

  const apply = async (action: CrystalVersionsRun["action"]) => {
    setBusy(true);
    setFailure("");
    try {
      const r = await versionsApi.apply(
        crystal.id,
        action,
        action === "later" || action === "stop" ? undefined : d.stamp,
      );
      if (action !== "later") setLast(r);
      refreshVersions(qc);
    } catch (e) {
      setFailure(codeOf(e) === "stamp_stale" ? t("versions.summary.stale") : versionError(e, t));
      void s.refetch();
    } finally {
      setBusy(false);
    }
  };
  const undo = async (run: CrystalVersionsRun) => {
    setBusy(true);
    try {
      const r = await versionsApi.undo(
        run.changeset_id ? { changeset: run.changeset_id } : { pairing: run.pairing ?? undefined },
      );
      setLast(null);
      setFailure(
        r.skipped ? t("versions.done.undone_skipped", { count: r.skipped }) : t("versions.done.undone"),
      );
      refreshVersions(qc);
    } catch (e) {
      setFailure(versionError(e, t));
    } finally {
      setBusy(false);
    }
  };

  if (place === "row" && !open)
    return (
      <div className="vsum vsum--row">
        <p>
          {asks
            ? t("versions.summary.line", { newer: c.newer, look: c.look })
            : t("versions.summary.line_quiet")}
        </p>
        {asks > 0 && (
          <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
            {t("versions.summary.open")}
          </Button>
        )}
      </div>
    );

  // a run answered «running» is done when the summary no longer runs it
  const done = !last
    ? null
    : last.state !== "running"
      ? last
      : !running
        ? { ...last, state: "done" as const, done: d.done }
        : null;
  const runTotal =
    last?.total || (running === "update" ? c.newer : running === "merge_sets" ? c.sets_only : c.equal);
  return (
    <section className="vsum" aria-label={t("versions.summary.title", { crystal: crystal.name })}>
      <p className="vsum__lead">
        {asks || c.kept ? t("versions.summary.shared", { count: d.shared }) : t("versions.summary.all_same")}
      </p>
      {(asks > 0 || c.kept > 0) && (
        <ul className="vsum__rows">
          {ROWS.filter((r) => c[r.key] > 0).map((r) => (
            <li key={r.key} data-row={r.key}>
              <span className="vsum__name">{t(`versions.summary.${r.key}`)}</span>
              <span className="vsum__n">{c[r.key]}</span>
              {r.action && (
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={busy || !!running}
                  onPress={() => void apply(r.action as CrystalVersionsRun["action"])}
                >
                  {t(
                    r.action === "update"
                      ? "versions.summary.update"
                      : r.action === "merge_sets"
                        ? "versions.summary.merge"
                        : "versions.summary.pair",
                  )}
                </Button>
              )}
              {r.show && (
                <Link className="navlink vsum__show" to="/records" search={{ versions: r.show } as never}>
                  {t("versions.summary.show")}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {running && (
        <p className="vsum__run" role="status">
          <Icon name="refresh" className="teamdlg__spin" />
          <span>{t(`versions.summary.running_${running}`, { done: d.done, total: runTotal })}</span>
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void apply("stop")}>
            {t("versions.summary.stop")}
          </Button>
        </p>
      )}
      {done && (
        <p className="vsum__run" role="status">
          <span>
            {done.state === "stopped"
              ? t("versions.summary.stopped", { count: done.done })
              : t(`versions.summary.done_${done.action}`, { count: done.done })}
            {done.skipped > 0 && ` ${t("versions.summary.skipped", { count: done.skipped })}`}
          </span>
          {(done.changeset_id || done.pairing) && (
            <button type="button" className="linkbtn" disabled={busy} onClick={() => void undo(done)}>
              {t("versions.act.undo")}
            </button>
          )}
        </p>
      )}
      {failure && (
        <p className="vsum__note" role="alert">
          {failure}
        </p>
      )}
      {place === "connect" && asks > 0 && (
        <div className="vsum__acts">
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void apply("later")}>
            {t("versions.summary.later")}
          </Button>
        </div>
      )}
    </section>
  );
}
