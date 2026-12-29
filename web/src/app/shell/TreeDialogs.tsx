import { useTranslation } from "react-i18next";
import { ExportForm } from "../../features/bundles/ExportForm";
import { Confirm } from "../../features/team/Confirm";
import { MoveDialog, useMoveRecords } from "../../features/write/move";
import type { FolderAt, Move } from "../../features/write/moveTree";
import { Window } from "../../ui/Window";
import { treePick } from "./folderTree";

/** Окна дерева: поделиться записями или перенести записи либо папку, удалить пустую папку. */
export default function TreeDialogs({
  sharing,
  moving,
  removing,
  onRemove,
  onFolder,
  onClose,
}: {
  sharing: string[] | null;
  moving: Move | null;
  removing: string | null;
  onRemove: (path: string) => Promise<void>;
  onFolder: (folder: FolderAt, parent: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const moveMany = useMoveRecords();
  if (removing)
    return (
      <Confirm
        title={t("folders.ask_delete")}
        text={removing}
        action={t("folders.delete")}
        onClose={onClose}
        run={() => onRemove(removing)}
      />
    );
  if (moving)
    return (
      <MoveDialog
        of={moving}
        onClose={onClose}
        onMove={(to) => {
          if ("folder" in moving) return onFolder(moving.folder, to ?? "");
          moveMany(moving.records, to);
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
