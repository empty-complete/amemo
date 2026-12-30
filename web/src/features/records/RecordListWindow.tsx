import { useTranslation } from "react-i18next";
import { Window } from "../../ui/Window";
import { ExportForm } from "../bundles/ExportForm";
import { MoveCrystalDialog } from "../crystals/MoveCrystalDialog";
import type { Summary } from "./listRows";

export default function RecordListWindow({
  mode,
  rows,
  close,
  finish,
  restore,
  built,
}: {
  mode: "crystal" | "export";
  rows: Pick<Summary, "ref" | "crystal">[];
  close: () => void;
  finish: () => void;
  restore: () => void;
  built: () => void;
}) {
  const { t } = useTranslation();
  const refs = rows.map((r) => r.ref);
  if (mode === "crystal")
    return (
      <MoveCrystalDialog
        records={rows}
        count={refs.length}
        refs={refs}
        onClose={close}
        onMoved={finish}
        onUndo={restore}
      />
    );
  return (
    <Window title={t("bundles.dialog")} onOpenChange={(o) => !o && close()}>
      <ExportForm refs={refs} onBuilt={built} />
    </Window>
  );
}
