// The backup from the screen (lit-10b; literature 10.10): the box «С файлами» (off by default; with it the snapshot
// carries the files from their places, and after a restore they are copies), «Сделать бэкап», «Файлов вне бэкапа»
// and «В бэкапе есть текст документов.». Once, while some file has no copy, the notice «Бэкап без файлов: …» with
// «С файлами» (ticks the same box) and «Понятно»; the box stays there after it is closed. Only the person of this
// service: on a team server the addresses refuse, and nothing is shown.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import { remember, remembered } from "../../ui/remember";
import "../documents/i18n/load";

export function BackupFiles() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const session = useQuery(q.session());
  const own = !!session.data?.owner && !session.data?.role;
  const [withFiles, setWithFiles] = useState(false);
  const [noticed, setNoticed] = useState(() => remembered("backup-notice"));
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
  const close = () => {
    remember("backup-notice");
    setNoticed(true);
  };
  const number = (n: number) => n.toLocaleString(i18n.language);
  return (
    <div className="backup-files">
      {!noticed && count > 0 && (
        <div className="backup-files__notice comes" role="status">
          <span>{t("docs.backup.notice", { count: number(count) })}</span>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              setWithFiles(true);
              close();
            }}
          >
            {t("docs.backup.do.with_files")}
          </Button>
          <Button size="sm" variant="ghost" onPress={close}>
            {t("docs.backup.do.ok")}
          </Button>
        </div>
      )}
      <div className="backup-files__do">
        <Check checked={withFiles} onChange={setWithFiles}>
          {t("docs.backup.do.with_files")}
        </Check>
        <Button size="sm" variant="secondary" isDisabled={make.isPending} onPress={() => make.mutate()}>
          <Icon name="archive" />
          {t("docs.backup.do.make")}
        </Button>
      </div>
      {/* the open notice already says the number */}
      {noticed && count > 0 && !(make.isSuccess && withFiles && make.data.outside_files === 0) && (
        <p>{t("docs.backup.outside", { count: number(count) })}</p>
      )}
      <p className="muted">{t("docs.backup.text")}</p>
      {make.error && <p role="alert">{errorText(make.error, t("region.offline"))}</p>}
    </div>
  );
}
