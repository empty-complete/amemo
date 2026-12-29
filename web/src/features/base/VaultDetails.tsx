import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { readError } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate, formatSize } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { RegionState } from "../../ui/RegionState";
import { useCopy } from "../../ui/useCopy";
import { Group, Row } from "../settings/Row";
import { BackupFiles } from "./BackupFiles";

type Base = components["schemas"]["Base"];

export function Facts({ base }: { base: Base }) {
  const { t, i18n } = useTranslation();
  const { copy, message } = useCopy(t("record.copy_failed"));
  const packs = base.packs.map((p) => `${p.name === "mine" ? t("basepage.mine") : p.name} ${p.version}`);
  const count = base.counts?.atoms;
  const known = typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
  return (
    <div className="basefacts">
      <Group title={t("basepage.base")} dense>
        <Row
          label={t("basepage.atoms")}
          value={known ? count.toLocaleString(i18n.language) : t("basepage.unavailable")}
        />
        <Row label={t("basepage.id")} hint={message && <span role="status">{message}</span>}>
          <span className="fld basefacts__id">
            <code>{base.base_id}</code>
            <IconButton
              icon="copy"
              label={t("basepage.copy")}
              onPress={() => void copy(base.base_id, t("record.copied"))}
            />
          </span>
        </Row>
      </Group>
      <Group title={t("basepage.versions")} dense>
        <Row label="amemo" value={base.amem_version} />
        <Row label={t("basepage.packs")} value={packs.join(", ") || t("basepage.unavailable")} />
      </Group>
    </div>
  );
}

export function VaultDetails() {
  const { t, i18n } = useTranslation();
  const backups = useQuery(q.backups());
  const missing = t("basepage.unavailable");
  return (
    <div className="vault-details__body">
      <Group label={t("basepage.backups")} dense>
        <BackupFiles />
        {backups.data ? (
          backups.data.length ? (
            backups.data.map((b) => (
              <Row
                key={b.name}
                label={b.name}
                value={[
                  b.created_at ? formatDate(b.created_at, i18n.language, true) : missing,
                  b.size == null ? missing : formatSize(b.size, i18n.language),
                ].join(" · ")}
              />
            ))
          ) : (
            <Row label={t("basepage.no_backups")} />
          )
        ) : backups.isError ? (
          <RegionState state="error" message={readError(backups.error)} retry={() => backups.refetch()} />
        ) : (
          <RegionState state="loading" />
        )}
      </Group>
    </div>
  );
}
