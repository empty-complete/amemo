// A top line of «Документы» (lit-17a): files of an older base that have no card yet, «Без карточки: 4 800», and
// «Создать». The service makes no card for them by itself; one press makes them all, a batch per request.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import type { TopProps } from "../DocumentsPage";

export function Top({ noCard: count }: TopProps) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: async () => {
      for (let round = 0; round < 1000; round++) {
        const got = data(await api.POST("/documents/cards", { body: {} }));
        if (!got.left || !got.created) return;
      }
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  if (count <= 0) return null;
  return (
    <div className="docs-top">
      <span>{t("docs.no_card", { count: count.toLocaleString(i18n.language) })}</span>
      <Button size="sm" variant="secondary" isPending={create.isPending} onPress={() => create.mutate()}>
        {t("docs.do.create")}
      </Button>
      {create.error && <span role="alert">{errorText(create.error, t("chat.offline"))}</span>}
    </div>
  );
}
