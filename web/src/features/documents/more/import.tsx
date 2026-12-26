// «Импорт» under «Ещё» of «Документы» (literature 8.2, lit-27): a .bib, .ris or .json file of another program becomes
// cards. The window is its own lazy chunk; a list file dropped on the page opens the same window (DocumentsPage).
import { Button } from "@heroui/react";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import "../i18n/load";

const Import = lazy(() => import("../Import"));

export default function ImportAction() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <span className="docs-action">
      <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
        <Icon name="upload" />
        {t("docs.import.do.import")}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <Import onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </span>
  );
}
