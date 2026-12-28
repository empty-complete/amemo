import { Button } from "@heroui/react";
import { useState } from "react";
import { Window, WindowFoot } from "../../ui/Window";
import { MoveDialog } from "../write/MoveDialog";
import { useMoveRecords } from "../write/move";
import { addTags } from "./addTags";
import type { Action } from "./listActions";
import { TagFilter } from "./RecordFilters";
import type { WindowChoice } from "./RecordMenu";

export default function RecordMenuWindows({
  dialog,
  crystal,
  busy,
  action,
  run,
  close,
}: {
  dialog: WindowChoice;
  crystal?: string;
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
    const refs = rows.map((r) => r.ref);
    return (
      <MoveDialog
        current={rows.length === 1 ? (rows[0]?.folder ?? null) : null}
        crystal={rows.length === 1 ? rows[0]?.crystal?.id : crystal}
        open
        onClose={close}
        onMove={(to, name) => {
          moveMany(refs, to, t("recordList.moved", { name, count: refs.length }), action.restore);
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
