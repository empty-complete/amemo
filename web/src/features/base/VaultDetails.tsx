// «Служебные сведения»: what a person sends when asked about their amemo — the number of the base, the version and the
// packs, copied in one press — and the backups.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate, formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { useCopy } from "../../ui/useCopy";
import { BackupFiles } from "./BackupFiles";

type Base = components["schemas"]["Base"];

function Facts({ base }: { base: Base }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("record.copy_failed"));
  const packs = base.packs.map((p) => `${p.name === "mine" ? t("basepage.mine") : p.name} ${p.version}`);
  // the copy also carries the digests: they tell two packs of one version apart, and nobody reads them here
  const text = [
    `${t("basepage.id")}: ${base.base_id}`,
    `${t("basepage.amemo")}: ${base.amem_version}`,
    `${t("basepage.packs")}:`,
    ...base.packs.map((p) => [p.name, p.version, p.digest].filter(Boolean).join(" ")),
  ].join("\n");
  return (
    <div className="basefacts">
      <dl className="basemeta">
        <dt>{t("basepage.id")}</dt>
        <dd className="mono">{base.base_id}</dd>
        <dt>{t("basepage.amemo")}</dt>
        <dd>{base.amem_version}</dd>
        <dt>{t("basepage.packs")}</dt>
        <dd>{packs.join(", ") || t("basepage.unavailable")}</dd>
      </dl>
      <Button size="sm" variant="ghost" onPress={() => void copy(text, t("record.copied"))}>
        <Icon name="copy" />
        {t("basepage.copy")}
      </Button>
      <span className="muted" aria-live="polite">
        {message}
      </span>
    </div>
  );
}

export function VaultDetails({ base }: { base?: Base }) {
  const { t, i18n } = useTranslation();
  const backups = useQuery(q.backups());
  const missing = t("basepage.unavailable");
  return (
    <div className="vault-details__body">
      {base && <Facts base={base} />}
      <section aria-label={t("basepage.backups")}>
        <BackupFiles />
        {backups.data ? (
          <table>
            <caption>{t("basepage.backups")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("basepage.file")}</th>
                <th scope="col">{t("basepage.when")}</th>
                <th scope="col">{t("basepage.size")}</th>
              </tr>
            </thead>
            <tbody>
              {backups.data.map((b) => (
                <tr key={b.name}>
                  <th scope="row">{b.name}</th>
                  <td>{b.created_at ? formatDate(b.created_at, i18n.language, true) : missing}</td>
                  <td>{b.size == null ? missing : formatSize(b.size, i18n.language)}</td>
                </tr>
              ))}
              {!backups.data.length && (
                <tr>
                  <td colSpan={3}>{t("basepage.no_backups")}</td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <>
            <h2>{t("basepage.backups")}</h2>
            {backups.isError ? (
              <RegionState
                state="error"
                message={errorText(backups.error, t("region.offline"))}
                retry={() => backups.refetch()}
              />
            ) : (
              <RegionState state="loading" />
            )}
          </>
        )}
      </section>
    </div>
  );
}
