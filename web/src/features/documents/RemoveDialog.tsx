// The question of «Убрать» (lit-17b): «Убрать 3 документа?» and «Текст страниц забудется.». A refusal names the
// records that cite the choice («Записи: 14»), and nothing is removed then.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { Window, WindowFoot } from "../../ui/Window";
import type { DocumentRowData } from "./useDocuments";

export function RemoveDialog({
  rows,
  onClose,
  onDone,
}: {
  rows: DocumentRowData[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const remove = useMutation({
    mutationFn: async () =>
      data(await api.POST("/documents/remove", { body: { ids: rows.map((r) => r.id) } })),
    onSuccess: onDone,
  });
  const err = remove.error;
  const cited =
    err instanceof ApiError && err.code === "document_cited" ? Number(err.extra.records ?? 0) : null;
  const busy = remove.isPending;
  return (
    <Window
      title={t("docs.remove.title", { count: rows.length })}
      role="alertdialog"
      describedBy="docs-remove-text"
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
      <p id="docs-remove-text">{t("docs.remove.text")}</p>
      {cited !== null && <p role="alert">{t("docs.records", { count: cited })}</p>}
      {err && cited === null && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
      <WindowFoot>
        {/* the safe choice takes the focus */}
        <Button size="sm" variant="ghost" autoFocus onPress={onClose} isDisabled={busy}>
          {t("crystals.cancel")}
        </Button>
        <Button size="sm" variant="danger" isPending={busy} onPress={() => remove.mutate()}>
          <Icon name="minus" />
          {t("docs.do.remove")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
