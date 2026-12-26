// «Верно» for the chosen drafts (lit-17b): their cards become checked. A row that is not a draft card is left alone.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { Icon } from "../../../ui/icons";
import type { ActionProps } from "../SelectionBar";

/** Place in the bar: «Верно» 1, «Хранить копию» 2 (lit-10a), «Убрать» 3, «Удалить» 4; later parts take 5 and on. */
export const order = 1;

export function Action({ rows, done }: ActionProps) {
  const { t } = useTranslation();
  const cards = rows.filter((r) => r.card && r.status === "draft").map((r) => r.card as string);
  const check = useMutation({
    mutationFn: async () => data(await api.POST("/documents/status", { body: { cards } })),
    onSuccess: done,
  });
  if (!cards.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" isPending={check.isPending} onPress={() => check.mutate()}>
        <Icon name="check" />
        {t("docs.do.correct")}
      </Button>
      {check.error && <span role="alert">{errorText(check.error, t("chat.offline"))}</span>}
    </>
  );
}
