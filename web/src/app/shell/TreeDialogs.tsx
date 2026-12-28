import { useTranslation } from "react-i18next";
import { ExportForm } from "../../features/bundles/ExportForm";
import { MoveDialog, useMoveRecords } from "../../features/write/move";
import type { FolderAt, Move } from "../../features/write/moveTree";
import { Window } from "../../ui/Window";
import { treePick } from "./folderTree";

/** Окна дерева: поделиться записями или перенести записи либо папку. */
export default function TreeDialogs({
  sharing,
  moving,
  onFolder,
  onClose,
}: {
  sharing: string[] | null;
  moving: Move | null;
  onFolder: (folder: FolderAt, parent: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const moveMany = useMoveRecords();
  if (moving)
    return (
      <MoveDialog
        of={moving}
        onClose={onClose}
        onMove={(to) => {
          if ("folder" in moving) return onFolder(moving.folder, to ?? "");
          const refs = moving.records.map((r) => r.ref);
          moveMany(refs, to, t("folders.moved_many", { count: refs.length, to: to ?? t("folders.unfiled") }));
          treePick.clear();
        }}
      />
    );
  return (
    <Window title={t("tree.share_title")} isOpen={sharing != null} onOpenChange={(o) => !o && onClose()}>
      <p className="muted">{t("tree.share_hint")}</p>
      {sharing && <ExportForm refs={sharing} share />}
    </Window>
  );
}
