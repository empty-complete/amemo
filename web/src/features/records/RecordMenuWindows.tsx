import { Button } from "@heroui/react";
import { useState } from "react";
import { Window, WindowFoot } from "../../ui/Window";
import { MoveDialog, useMoveRecords } from "../write/move";
import { addTags } from "./addTags";
import type { Action } from "./listActions";
import { TagFilter } from "./RecordFilters";
import type { WindowChoice } from "./RecordMenu";

export default function RecordMenuWindows({
  dialog,
  busy,
  action,
  run,
  close,
}: {
  dialog: WindowChoice;
  busy: boolean;
  action: Action;
  run: (work: () => Promise<void>) => Promise<void>;
  close: () => void;
}) {
  const { t } = action;
  const [tags, setTags] = useState<string[]>([]);
  const moveMany = useMoveRecords();
  const { rows } = dialog;
  if (dialog.mode === "folder") {
    return (
      <MoveDialog
        of={{ records: rows }}
        onClose={close}
        onMove={(to) => {
          moveMany(rows, to, action.restore);
          action.finish();
        }}
      />
    );
  }
  return (
    <Window title={t("recordList.tag")} onOpenChange={(o) => !o && close()}>
      <TagFilter value={tags} onChange={setTags} />
      <WindowFoot>
        <Button variant="ghost" onPress={close}>
          {t("edit.cancel")}
        </Button>
        <Button
          isDisabled={!tags.length}
          isPending={busy}
          onPress={() =>
            void run(async () => {
              await addTags(rows, tags, action);
              close();
            })
          }
        >
          {t("recordList.add")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
