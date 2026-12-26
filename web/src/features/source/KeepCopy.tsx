// «Хранить копию» beside «Только в файле» on the source panel (lit-10a, П6.38): a scan without text is kept by a press
// right at the source; the line then says «Копия сохранена.». Its own chunk: the strings of the documents load with it.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import "../documents/i18n/load";

export default function KeepCopy({ id, version }: { id: string; version: number }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const keep = useMutation({
    mutationFn: async () =>
      data(await api.POST("/objects/{id}/versions/{n}/copy", { params: { path: { id, n: version } } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["object", id] }),
  });
  if (keep.isSuccess) return <span className="muted">{t("docs.file.kept")}</span>;
  return (
    <>
      <Button size="sm" variant="ghost" onPress={() => keep.mutate()} isDisabled={keep.isPending}>
        <Icon name="archive" />
        {t("docs.file.do.keep")}
      </Button>
      {keep.error && <span role="alert">{errorText(keep.error, t("chat.offline"))}</span>}
    </>
  );
}
