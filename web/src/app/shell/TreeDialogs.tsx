import { useTranslation } from "react-i18next";
import { ExportForm } from "../../features/bundles/ExportForm";
import { MoveDialog } from "../../features/write/MoveDialog";
import { useMoveRecords } from "../../features/write/move";
import { Window } from "../../ui/Window";
import { treePick } from "./folderTree";

/** Окна для записей дерева: поделиться (подборка с исходными файлами) и перенести в папку. */
export default function TreeDialogs({
  sharing,
  moving,
  onClose,
}: {
  sharing: string[] | null;
  moving: string[] | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const moveMany = useMoveRecords();
  return (
    <>
      <Window title={t("tree.share_title")} isOpen={sharing != null} onOpenChange={(o) => !o && onClose()}>
        <p className="muted">{t("tree.share_hint")}</p>
        {sharing && <ExportForm refs={sharing} share />}
      </Window>
      <MoveDialog
        current={null}
        open={moving != null}
        onClose={onClose}
        onMove={(to, name) => {
          if (moving) moveMany(moving, to, t("folders.moved_many", { count: moving.length, to: name }));
          treePick.clear();
        }}
      />
    </>
  );
}
