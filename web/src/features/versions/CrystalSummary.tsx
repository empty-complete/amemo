// The summary of a cloud crystal against my records (screen 3 of the spec), on the crystal's page in Settings: the row
// «Версии», and «Открыть» shows the rest, each in a row of its own with its button at the right. Nothing was replaced,
// and the person is not asked record by record: «Обновить» the records I did not change, «Объединить» those that differ
// only in tags and other sets, «Показать» opens Records with the filter «Версии». Every bulk action carries the stamp
// of the numbers shown and has one undo.
import { Button, buttonVariants } from "@heroui/react";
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
import { recordPath } from "../records/RecordLinks";
import { Group, Row } from "../settings/Row";
import { DocumentLines } from "./DocumentLines";
import { Exposure, needsExposure } from "./Exposure";
import { codeOf, versionError } from "./words";
import "./i18n/load";
import "./versions.css";

type Part = { key: keyof Counts; action?: "update" | "merge_sets" | "pair_equal"; show?: VersionsRow };
type Counts = {
  same: number;
  newer: number;
  mine_newer: number;
  sets_only: number;
  look: number;
  kept: number;
  equal: number;
};

const ROWS: Part[] = [
  { key: "same" },
  { key: "newer", action: "update" },
  { key: "mine_newer", show: "mine_newer" },
  { key: "sets_only", action: "merge_sets" },
  { key: "look", show: "look" },
  { key: "kept", show: "kept" },
  { key: "equal", action: "pair_equal" },
];

const DEEDS = { update: "update", merge_sets: "merge", pair_equal: "pair" } as const;

type Place = {
  crystal: { id: string; name: string };
  /** A link to a page: close Settings over it, or the page opens unseen. */
  onLeave?: () => void;
};

export function CrystalSummary(props: Place) {
  const { t } = useTranslation();
  return (
    <Group label={t("versions.summary.title", { crystal: props.crystal.name })}>
      <Summary {...props} />
      <Also crystal={props.crystal} onLeave={props.onLeave} />
      <NotSent crystal={props.crystal} onLeave={props.onLeave} />
    </Group>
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
  const told = differ?.count ? t("versions.sum.also_differ", { count: differ.count }) : "";
  return (
    <>
      {also.map((a) => (
        <Row
          key={a.crystal.id}
          long
          label={t("versions.sum.also", { crystal: a.crystal.name, count: a.count })}
        />
      ))}
      {told && (
        <Row label={told}>
          {!open && (
            <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
              {t("versions.sum.show")}
            </Button>
          )}
        </Row>
      )}
      {told && open && (
        <div className="setblock">
          <ul className="vsum__names" aria-label={told}>
            {differ?.records.map((r) => (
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
        </div>
      )}
    </>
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
  const told = t("versions.summary.unsent", { count: refused.length });
  return (
    <>
      <Row label={told}>
        {!open && (
          <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
            {t("versions.summary.show")}
          </Button>
        )}
      </Row>
      {open && (
        <div className="setblock">
          <ul className="vsum__names" aria-label={told}>
            {refused.map((r) => (
              <li key={r.ref}>
                <Link className="navlink" {...recordPath(r.ref)} onClick={onLeave}>
                  {r.label || r.ref}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function Summary({ crystal, onLeave }: Place) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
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

  // no comparison yet, an old service, none here, or it failed: the records are received all the same, so the row puts
  // no failure under that good news
  if (!d) return null;
  const c = d.counts;
  const differ = c.newer + c.mine_newer + c.sets_only + c.look + c.kept;
  const canOpen = differ > 0 || c.equal > 0;
  // A retired cloud copy can still need a look. A completed action can leave no rows at all.
  const showRecords = !s.isError && (d.shared > 0 || canOpen);
  const docs = d.documents ? d.documents.changed + d.documents.newer + d.documents.look : 0;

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
      const r = await versionsApi.apply(crystal.id, action, action === "stop" ? undefined : d.stamp);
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
    <Row
      long
      label={
        <span className="vsum__run" role="status">
          {run.state === "stopped"
            ? t("versions.summary.stopped", { count: run.done })
            : run.state === "failed"
              ? t("versions.summary.failed", { count: run.done })
              : t(`versions.summary.done_${run.action}`, { count: run.done })}
          {run.skipped > 0 && ` ${t("versions.summary.skipped", { count: run.skipped })}`}
        </span>
      }
    >
      {(run.changeset_id || run.pairing) && (
        <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void undo(run)}>
          {t("versions.act.undo")}
        </Button>
      )}
    </Row>
  );
  const progress = running && (
    <Row
      long
      label={
        <span className="vsum__run" role="status">
          <Icon name="refresh" className="teamdlg__spin" />
          {t(`versions.summary.running_${running.action}`, { done: running.done, total: running.total })}
        </span>
      }
    >
      <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void apply("stop")}>
        {t("versions.summary.stop")}
      </Button>
    </Row>
  );
  const line = differ
    ? t("versions.summary.different", { count: differ })
    : c.equal
      ? t("versions.summary.apart", { count: c.equal })
      : null;
  const shared =
    d.shared > 0 &&
    (canOpen || docs ? t("versions.summary.shared", { count: d.shared }) : t("versions.summary.all_same"));
  const value = !open && line ? <span className="vsum__count">{line}</span> : null;
  const hint = open ? shared : !canOpen && !docs && t("versions.summary.line_quiet");

  return (
    <>
      {showRecords && (
        <Row label={t("versions.title")} value={value} hint={hint}>
          {!open && canOpen && (
            <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
              {t("versions.summary.open")}
            </Button>
          )}
        </Row>
      )}
      {/* Keep the last document result mounted as the record rows appear and disappear. */}
      <DocumentLines crystal={crystal.id} documents={s.isError ? undefined : d.documents} onLeave={onLeave} />
      {showRecords &&
        open &&
        ROWS.filter((r) => c[r.key] > 0).map(({ key, action, show }) => (
          <Row key={key} label={t(`versions.summary.${key}`)} value={c[key].toLocaleString(i18n.language)}>
            {action && (
              <Button
                size="sm"
                variant="outline"
                isDisabled={busy || !!running}
                onPress={() => (action === "pair_equal" ? void apply(action) : ask(action))}
              >
                {t(`versions.summary.${DEEDS[action]}`)}
              </Button>
            )}
            {show && (
              <Link
                className={buttonVariants({ size: "sm", variant: "outline" })}
                to="/records"
                search={{ crystal: crystal.id, versions: show } as never}
                onClick={onLeave}
              >
                {t("versions.summary.show")}
              </Link>
            )}
          </Row>
        ))}
      {showRecords && asking && (
        <div className="setblock">
          <Exposure
            exposes={d.exposes}
            crystal={crystal.name}
            busy={busy}
            onCancel={() => setAsking(null)}
            onOk={() => {
              setAsking(null);
              void apply(asking);
            }}
          />
        </div>
      )}
      {progress}
      {result}
      {failure && (
        <div className="setblock">
          <p className="vsum__note" role="alert">
            {failure}
          </p>
        </div>
      )}
    </>
  );
}
