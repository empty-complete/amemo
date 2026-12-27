// «Экспорт» under «Ещё» of «Документы» (literature 8.1 and chapter 12): the window of the selection bar for every
// card, with the remembered files and their «Обновить», no row ticked. The window is its own lazy chunk.
import { Button } from "@heroui/react";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import "../i18n/load";

const Export = lazy(() => import("../Export"));

export default function ExportAll() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <span className="docs-action">
      <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
        <Icon name="download" />
        {t("docs.export.do.export")}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <Export source={{ all: true }} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </span>
  );
}
