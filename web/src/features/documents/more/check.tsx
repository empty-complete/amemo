// «Проверить файлы» under «Ещё» of «Документы» (lit-9): every place by a press, the fingerprint again only for files
// that changed; the answer «Не найдено: 3 · Изменилось: 1», and «Искали не везде.» when a limit stopped the search.
// No watcher walks the folders by itself.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { Icon } from "../../../ui/icons";
import "../i18n/load";

export default function CheckFiles() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const check = useMutation({
    mutationFn: async () => data(await api.POST("/documents/check")),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  return (
    <span className="docs-action">
      <Button size="sm" variant="ghost" onPress={() => check.mutate()} isDisabled={check.isPending}>
        <Icon name="refresh" />
        {t("docs.do.check")}
      </Button>
      {check.data && (
        <span role="status">
          {t("docs.checked", check.data)}
          {check.data.cut && ` · ${t("error.partly")}`}
        </span>
      )}
      {check.error && <span role="alert">{errorText(check.error, t("chat.offline"))}</span>}
    </span>
  );
}
