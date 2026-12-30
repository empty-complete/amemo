// Only the owner of the local service can make a backup here. Files are included only by choice.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import { Row } from "../settings/Row";
import "../documents/i18n/load";

export function BackupFiles() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const session = useQuery(q.session());
  const own = !!session.data?.owner && !session.data?.role;
  const [withFiles, setWithFiles] = useState(false);
  const outside = useQuery({
    queryKey: ["backups", "outside"],
    queryFn: async () => data(await api.GET("/backups/outside")),
    enabled: own,
  });
  const make = useMutation({
    mutationFn: async () => data(await api.POST("/backups/snapshot", { body: { with_files: withFiles } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["backups"] });
    },
  });
  if (!own) return null;
  const count = make.data?.outside_files ?? outside.data?.outside_files ?? 0;
  return (
    <>
      <Row
        label={
          <Check checked={withFiles} onChange={setWithFiles} disabled={make.isPending}>
            {t("docs.backup.do.with_files")}
          </Check>
        }
        fault={make.error && errorText(make.error, t("region.offline"))}
      >
        <Button size="sm" variant="outline" isPending={make.isPending} onPress={() => make.mutate()}>
          <Icon name="archive" />
          {t("docs.backup.do.make")}
        </Button>
      </Row>
      <div className="backup-files">
        {count > 0 && <p>{t("docs.backup.outside", { count: count.toLocaleString(i18n.language) })}</p>}
        <p>{t("docs.backup.text")}</p>
      </div>
    </>
  );
}
