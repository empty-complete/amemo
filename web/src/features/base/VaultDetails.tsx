import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate, formatSize } from "../../ui/format";
import { RegionState } from "../../ui/RegionState";

type Counts = Record<string, number>;
type Stats = {
  days?: number;
  records?: { atoms?: Counts; entities?: Counts };
  queue?: Record<string, { queued?: number; claimed?: number }>;
  done?: { by_reason?: Record<string, { count: number; median_s: number | null }> };
  verdicts?: Counts;
};

type Row = { key: string; label: string; cells: string[] };

function DetailTable({
  title,
  columns,
  rows,
  empty,
  numeric = false,
}: {
  title: string;
  columns: string[];
  rows: Row[];
  empty: string;
  numeric?: boolean;
}) {
  return (
    <table>
      <caption>{title}</caption>
      <thead>
        <tr>
          {columns.map((col, i) => (
            <th key={col} scope="col" className={numeric && i > 0 ? "n" : undefined}>
              {col}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length ? (
          rows.map(({ key, label, cells }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              {cells.map((cell, i) => (
                <td key={columns[i + 1]} className={numeric ? "n" : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))
        ) : (
          <tr>
            <td colSpan={columns.length}>{empty}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

function ReviewTables({ stats }: { stats: Stats }) {
  const { t, i18n } = useTranslation();
  const missing = t("basepage.unavailable");
  const num = (n: number | undefined) => (typeof n === "number" ? n.toLocaleString(i18n.language) : missing);
  const { atoms, entities } = stats.records ?? {};
  const statuses = new Set([...Object.keys(atoms ?? {}), ...Object.keys(entities ?? {})]);
  const reasons = new Set([...Object.keys(stats.queue ?? {}), ...Object.keys(stats.done?.by_reason ?? {})]);
  return (
    <>
      <DetailTable
        title={t("basepage.records")}
        columns={[t("basepage.status"), t("basepage.atoms"), t("basepage.entities")]}
        rows={Array.from(statuses, (key) => ({
          key,
          label: t(`status.${key}`, { defaultValue: key }),
          cells: [num(atoms?.[key]), num(entities?.[key])],
        }))}
        empty={missing}
        numeric
      />
      <DetailTable
        title={t("basepage.queue")}
        columns={[
          t("review.reason"),
          t("basepage.waiting"),
          t("basepage.claimed"),
          t("basepage.decision_time", { n: stats.days ?? 7 }),
        ]}
        rows={Array.from(reasons, (key) => {
          const outcome = stats.done?.by_reason?.[key];
          const median = outcome?.median_s;
          return {
            key,
            label: t(`review.r.${key}`, { defaultValue: key }),
            cells: [
              num(stats.queue?.[key]?.queued),
              num(stats.queue?.[key]?.claimed),
              median != null
                ? t("basepage.seconds", {
                    n: median.toLocaleString(i18n.language, { maximumFractionDigits: 1 }),
                  })
                : outcome?.count === 0
                  ? t("basepage.no_decisions")
                  : missing,
            ],
          };
        })}
        empty={stats.queue ? t("basepage.no_items") : missing}
        numeric
      />
      <DetailTable
        title={t("basepage.verdicts")}
        columns={[t("basepage.verdict"), t("basepage.check_count")]}
        rows={Object.entries(stats.verdicts ?? {}).map(([key, n]) => ({
          key,
          label: t(`source.verdict.${key === "unchecked" ? "none" : key}`, { defaultValue: key }),
          cells: [num(n)],
        }))}
        empty={stats.verdicts ? t("basepage.no_items") : missing}
        numeric
      />
    </>
  );
}

export function VaultDetails({ base }: { base?: components["schemas"]["Base"] }) {
  const { t, i18n } = useTranslation();
  const stats = useQuery(q.reviewStats(7));
  const backups = useQuery(q.backups());
  const missing = t("basepage.unavailable");
  const issue = (error: unknown, retry: () => void) => (
    <RegionState state="error" message={errorText(error, t("region.offline"))} retry={retry} />
  );
  let diagnosticTables: ReactNode;
  if (stats.isPending) diagnosticTables = <RegionState state="loading" />;
  else if (stats.isError) diagnosticTables = issue(stats.error, () => stats.refetch());
  else diagnosticTables = <ReviewTables stats={stats.data} />;

  return (
    <div className="vault-details__body">
      <section aria-labelledby="vault-diagnostics">
        <h2 id="vault-diagnostics">{t("basepage.diagnostics")}</h2>
        <div className="basegrid">{diagnosticTables}</div>
        <Link to="/review">{t("basepage.to_review")}</Link>
      </section>
      {base && (
        <DetailTable
          title={t("basepage.packs")}
          columns={[t("basepage.pack"), t("basepage.version"), t("basepage.digest")]}
          rows={base.packs.map((p) => ({
            key: p.name,
            label: p.name === "mine" ? t("basepage.mine") : p.name,
            cells: [p.version, p.digest ?? missing],
          }))}
          empty={t("basepage.no_items")}
        />
      )}
      <section aria-label={t("basepage.backups")}>
        {backups.data ? (
          <DetailTable
            title={t("basepage.backups")}
            columns={[t("basepage.file"), t("basepage.when"), t("basepage.size")]}
            rows={backups.data.map((b) => ({
              key: b.name,
              label: b.name,
              cells: [
                b.created_at ? formatDate(b.created_at, i18n.language, true) : missing,
                b.size == null ? missing : formatSize(b.size, i18n.language),
              ],
            }))}
            empty={t("basepage.no_backups")}
          />
        ) : (
          <>
            <h2>{t("basepage.backups")}</h2>
            {backups.isError ? (
              issue(backups.error, () => backups.refetch())
            ) : (
              <RegionState state="loading" />
            )}
          </>
        )}
      </section>
      {base && (
        <dl className="basemeta">
          <dt>{t("basepage.id")}</dt>
          <dd className="mono">{base.base_id}</dd>
          <dt>{t("basepage.amemo")}</dt>
          <dd>{base.amem_version}</dd>
        </dl>
      )}
    </div>
  );
}
