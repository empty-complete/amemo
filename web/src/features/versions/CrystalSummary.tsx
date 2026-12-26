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
import { type LangString, pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { recordPath } from "../records/RecordList";
import { DocumentLines } from "./DocumentLines";
import { Exposure, needsExposure } from "./Exposure";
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

/** The parts of the one line in the crystal's row, in the order of the rows. */
const LINE: (keyof Counts)[] = ["newer", "mine_newer", "sets_only", "look", "kept", "equal"];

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
  /** A link to a page: close the windows over it (Settings, the connect dialog), or the page opens unseen. */
  onLeave?: () => void;
};

export function CrystalSummary(props: Place) {
  return (
    <>
      <Summary {...props} />
      <Also crystal={props.crystal} onLeave={props.onLeave} />
      <NotSent crystal={props.crystal} onLeave={props.onLeave} />
    </>
  );
}

/** net-2: the records of this crystal that other cloud crystals hold too, «Есть и в кристалле «X»: N» per crystal
 * (equal texts are one row already: no button), and «Текст другой: N» · «Показать», which lists them; each pair is
 * decided in «Версии» of the record. Nothing when no record is in another crystal. */
function Also({ crystal, onLeave }: { crystal: { id: string; name: string }; onLeave?: () => void }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const s = useQuery({ ...versionsQ.crystal(crystal.id), retry: false });
  const also = s.data?.also ?? [];
  const differ = s.data?.also_differ;
  if (!also.length) return null;
  return (
    <div className="vsum vsum--row vsum--also">
      {also.map((a) => (
        <p key={a.crystal.id}>{t("versions.sum.also", { crystal: a.crystal.name, count: a.count })}</p>
      ))}
      {!!differ?.count && (
        <>
          <p>{t("versions.sum.also_differ", { count: differ.count })}</p>
          {!open ? (
            <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
              {t("versions.sum.show")}
            </Button>
          ) : (
            <ul className="vsum__unsent" aria-label={t("versions.sum.also_differ", { count: differ.count })}>
              {differ.records.map((r) => (
                <li key={r.ref}>
                  <Link
                    className="navlink"
                    {...recordPath(r.ref)}
                    search={{ view: "versions" } as never}
                    onClick={onLeave}
                  >
                    {pickText(r.label as LangString | string | null, i18n.language) || r.ref}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** Records the server refused (a lost record sent again included, sync.resend_lost «failed»): one line with the
 * number and «Показать», which lists them; each record page offers sending it again. Nothing when there are none or
 * the crystal is not connected here. */
function NotSent({ crystal, onLeave }: { crystal: { id: string; name: string }; onLeave?: () => void }) {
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
              <Link className="navlink" {...recordPath(r.ref)} onClick={onLeave}>
                {r.label || r.ref}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Summary({ crystal, place, onLeave }: Place) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(place === "connect");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // «Одной записью» answers at once and never comes back in the summary; the long runs are read from `last`
  const [paired, setPaired] = useState<CrystalVersionsRun | null>(null);
  const [undone, setUndone] = useState<string | null>(null);
  // a bulk write into personal records asks first when a chat or the Catalyst would read the cloud text
  const [asking, setAsking] = useState<null | "update" | "merge_sets">(null);
  const s = useQuery({
    ...versionsQ.crystal(crystal.id),
    refetchInterval: (query) =>
      query.state.data?.running || query.state.data?.last?.state === "running" ? 1500 : false,
  });
  const d = s.data;

  if (s.isPending) return place === "connect" ? <RegionState state="loading" /> : null;
  if (s.isError || !d) {
    // an old service or no versions here: the connect dialog keeps its own words, the row shows nothing
    if (codeOf(s.error) === "not_ready" || place === "row") return null;
    return <RegionState state="error" message={versionError(s.error, t)} retry={() => s.refetch()} />;
  }
  const c = d.counts;
  const asks = c.newer + c.mine_newer + c.sets_only + c.look + c.equal;
  const differ = asks + c.kept;
  // the lines «Документы» (lit-32): cards are counted apart from records and never asked about one by one
  const docs = d.documents ? d.documents.changed + d.documents.newer + d.documents.look : 0;
  if (!d.shared && !c.equal) return null;
  // «Потом» closes it for good in the dialog; Settings keeps a line
  if (place === "connect" && d.later) return null;

  // the run to show: the one the summary reports (running or last), else the pairing just made; an undone one goes
  const server = d.last && d.last.action !== "later" && d.last.action !== "stop" ? d.last : null;
  const runOf = (r: CrystalVersionsRun | null) =>
    r && !(undone && (r.changeset_id === undone || r.pairing === undone)) ? r : null;
  // a pairing just made is shown over an earlier finished run the summary still reports (pair_equal is not a run)
  const run = (server?.state === "running" ? runOf(server) : null) ?? runOf(paired) ?? runOf(server);
  const running = run?.state === "running" ? run : null;

  const apply = async (action: CrystalVersionsRun["action"]) => {
    setBusy(true);
    setFailure("");
    try {
      const r = await versionsApi.apply(
        crystal.id,
        action,
        action === "later" || action === "stop" ? undefined : d.stamp,
      );
      setPaired(action === "pair_equal" ? r : null);
      setUndone(null);
      refreshVersions(qc);
    } catch (e) {
      setFailure(codeOf(e) === "stamp_stale" ? t("versions.summary.stale") : versionError(e, t));
    } finally {
      // a run is finished only by a summary read after the click
      void s.refetch();
      setBusy(false);
    }
  };
  const ask = (action: "update" | "merge_sets") =>
    needsExposure(d.exposes) ? setAsking(action) : void apply(action);
  const undo = async (r: CrystalVersionsRun) => {
    setBusy(true);
    try {
      const u = await versionsApi.undo(
        r.changeset_id ? { changeset: r.changeset_id } : { pairing: r.pairing ?? undefined },
      );
      setUndone(r.changeset_id ?? r.pairing ?? null);
      setFailure(
        u.skipped ? t("versions.done.undone_skipped", { count: u.skipped }) : t("versions.done.undone"),
      );
      refreshVersions(qc);
    } catch (e) {
      setFailure(versionError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const result = run && !running && (
    <p className="vsum__run" role="status">
      <span>
        {run.state === "stopped"
          ? t("versions.summary.stopped", { count: run.done })
          : run.state === "failed"
            ? t("versions.summary.failed", { count: run.done })
            : t(`versions.summary.done_${run.action}`, { count: run.done })}
        {run.skipped > 0 && ` ${t("versions.summary.skipped", { count: run.skipped })}`}
      </span>
      {(run.changeset_id || run.pairing) && (
        <button type="button" className="linkbtn" disabled={busy} onClick={() => void undo(run)}>
          {t("versions.act.undo")}
        </button>
      )}
    </p>
  );
  const progress = running && (
    <p className="vsum__run" role="status">
      <Icon name="refresh" className="teamdlg__spin" />
      <span>
        {t(`versions.summary.running_${running.action}`, { done: running.done, total: running.total })}
      </span>
      <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void apply("stop")}>
        {t("versions.summary.stop")}
      </Button>
    </p>
  );
  const exposure = asking && (
    <Exposure
      exposes={d.exposes}
      crystal={crystal.name}
      busy={busy}
      onCancel={() => setAsking(null)}
      onOk={() => {
        const a = asking;
        setAsking(null);
        void apply(a);
      }}
    />
  );

  if (place === "row" && !open) {
    // one line of the parts that are not zero; «Всё совпадает.» only when nothing differs
    const parts = LINE.filter((k) => c[k] > 0).map((k) => t(`versions.summary.part_${k}`, { count: c[k] }));
    return (
      <div className="vsum vsum--row">
        <p>{parts.length || docs ? parts.join(" ") : t("versions.summary.line_quiet")}</p>
        <DocumentLines crystal={crystal.id} documents={d.documents} onLeave={onLeave} />
        {differ > 0 && (
          <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
            {t("versions.summary.open")}
          </Button>
        )}
        {progress}
        {result}
      </div>
    );
  }

  return (
    <section className="vsum" aria-label={t("versions.summary.title", { crystal: crystal.name })}>
      {d.shared > 0 && (
        <p className="vsum__lead">
          {differ || docs
            ? t("versions.summary.shared", { count: d.shared })
            : t("versions.summary.all_same")}
        </p>
      )}
      <DocumentLines crystal={crystal.id} documents={d.documents} onLeave={onLeave} />
      {differ > 0 && (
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
                  onPress={() =>
                    r.action === "pair_equal"
                      ? void apply("pair_equal")
                      : ask(r.action as "update" | "merge_sets")
                  }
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
                <Link
                  className="navlink vsum__show"
                  to="/records"
                  search={{ crystal: crystal.id, versions: r.show } as never}
                  onClick={onLeave}
                >
                  {t("versions.summary.show")}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {exposure}
      {progress}
      {result}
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
