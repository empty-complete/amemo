import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Radios } from "../../ui/Radios";
import { Window, WindowFoot } from "../../ui/Window";
import { useMoveRecord } from "./move";
import "./write.css";

type Folder = components["schemas"]["Folder"];
const flat = (fs: Folder[], depth = 0): { path: string; name: string; depth: number }[] =>
  fs.flatMap((f) => [{ path: f.path, name: f.name, depth }, ...flat(f.children, depth + 1)]);

/** «Перенести в папку» — то же, что перетаскивание, но из меню записи. */
export function MoveDialog({
  recordRef,
  current,
  open,
  onClose,
  onMove,
  crystal,
}: {
  recordRef?: string;
  /** Only the folders this crystal has: a member of a cloud crystal files into its folders, an admin makes new ones. */
  crystal?: string;
  current: string | null;
  open: boolean;
  onClose: () => void;
  /** Свой перенос (выбранные записи списком); без него — перенос одной записи recordRef. */
  onMove?: (folder: string | null, name: string) => void;
}) {
  const { t } = useTranslation();
  const tree = useQuery({ ...q.folders(crystal ? { crystal } : {}), enabled: open });
  const move = useMoveRecord();
  const [to, setTo] = useState<string>(current ?? "-");
  const items = flat(tree.data?.folders ?? []);
  return (
    <Window title={t("folders.move_title")} isOpen={open} onOpenChange={(o) => !o && onClose()}>
      <Radios
        label={t("folders.move_title")}
        value={to}
        onChange={setTo}
        options={[
          ...items.map((f) => ({ value: f.path, label: f.name, depth: f.depth })),
          { value: "-", label: t("folders.unfiled") },
        ]}
      />
      <WindowFoot>
        <Button variant="ghost" onPress={onClose}>
          {t("edit.cancel")}
        </Button>
        <Button
          className="pillbtn"
          isDisabled={!onMove && to === (current ?? "-")}
          onPress={() => {
            const name = to === "-" ? t("folders.unfiled") : (items.find((x) => x.path === to)?.name ?? to);
            if (onMove) onMove(to === "-" ? null : to, name);
            else if (recordRef) move(recordRef, to === "-" ? null : to, t("folders.moved", { to: name }));
            onClose();
          }}
        >
          {t("folders.move_to")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
