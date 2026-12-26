// «Удалить» for the chosen rows «Без места» (lit-8, lit-17b): their held bytes are erased. In a mixed choice it acts
// only on those rows, and the question names their number; a file that records cite stays: «Записи: 14».
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError, errorText } from "../../../api/errors";
import { Icon } from "../../../ui/icons";
import type { ActionProps } from "../SelectionBar";

/** Place in the bar: «Верно» 1, «Хранить копию» 2 (lit-10a), «Убрать» 3, «Удалить» 4; later parts take 5 and on. */
export const order = 4;

export function Action({ rows, done }: ActionProps) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const held = [
    ...new Set(rows.filter((r) => r.state === "no_place" && r.digest).map((r) => r.digest as string)),
  ];
  const erase = useMutation({
    mutationFn: async () => {
      for (const digest of held)
        data(await api.DELETE("/documents/held/{digest}", { params: { path: { digest } } }));
    },
    onSuccess: () => {
      setAsking(false);
      done();
    },
  });
  if (!held.length) return null;
  const err = erase.error;
  const cited = err instanceof ApiError && err.code === "records" ? Number(err.extra.count ?? 0) : null;
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setAsking(!asking)}>
        <Icon name="trash" />
        {t("docs.held.do.remove")}
      </Button>
      {asking && (
        <span className="docs-select__ask">
          <span>{t("docs.held.remove", { count: held.length })}</span>
          <Button size="sm" variant="danger" isPending={erase.isPending} onPress={() => erase.mutate()}>
            {t("docs.held.do.remove")}
          </Button>
        </span>
      )}
      {cited !== null && <span role="alert">{t("docs.records", { count: cited })}</span>}
      {err && cited === null && <span role="alert">{errorText(err, t("chat.offline"))}</span>}
    </>
  );
}
