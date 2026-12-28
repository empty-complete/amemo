// «Удалить» of a row «Без места» (lit-8): the question, then the held bytes are erased; a cited file stays.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";

/** «Удалить» of a row «Без места»: the question, then the held bytes are erased; a cited file stays: «Записи: 14». */
export function RemoveHeld({ row }: { row: { digest?: string | null; records: number } }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: async () =>
      data(await api.DELETE("/documents/held/{digest}", { params: { path: { digest: row.digest ?? "" } } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  const err = remove.error;
  const cited = err instanceof ApiError && err.code === "records" ? Number(err.extra.count ?? 0) : null;
  return (
    <span className="docs-row__remove">
      <IconButton icon="trash" label={t("docs.held.do.remove")} onPress={() => setAsking(!asking)} />
      {asking && !remove.isSuccess && (
        <span>
          <span>{t("docs.held.remove", { count: 1 })}</span>{" "}
          <Button size="sm" variant="danger" onPress={() => remove.mutate()} isDisabled={remove.isPending}>
            {t("docs.held.do.remove")}
          </Button>
        </span>
      )}
      {cited !== null ? (
        <span role="alert">{t("docs.records", { count: cited })}</span>
      ) : (
        row.records > 0 && (
          <span className="muted docs-row__records">{t("docs.records", { count: row.records })}</span>
        )
      )}
      {err && cited === null && <span role="alert">{errorText(err, t("chat.offline"))}</span>}
    </span>
  );
}
