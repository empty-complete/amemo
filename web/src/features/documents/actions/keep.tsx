// «Хранить копию» for the chosen documents (lit-10a joined to lit-17b; spec 6.7, chapter 12): the bytes of each chosen
// file go into amemo's storage once, as the button of the block «Файл» does. Only rows whose file is here: in place,
// in Zotero, or held without a place; a copy already kept and a file not on this computer are left alone.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { Icon } from "../../../ui/icons";
import type { ActionProps } from "../SelectionBar";

/** Place in the bar: «Верно» 1, «Хранить копию» 2, «Убрать» 3. */
export const order = 2;

const HERE = new Set(["in_place", "in_zotero", "no_place"]);

export function Action({ rows, done }: ActionProps) {
  const { t } = useTranslation();
  const files = rows.filter((r) => r.object && r.version && r.kind === "file" && HERE.has(r.state ?? ""));
  const keep = useMutation({
    mutationFn: async () => {
      for (const r of files)
        data(
          await api.POST("/objects/{id}/versions/{n}/copy", {
            params: { path: { id: r.object as string, n: r.version as number } },
          }),
        );
    },
    onSuccess: done,
  });
  if (!files.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" isPending={keep.isPending} onPress={() => keep.mutate()}>
        <Icon name="archive" />
        {t("docs.file.do.keep")}
      </Button>
      {keep.error && <span role="alert">{errorText(keep.error, t("chat.offline"))}</span>}
    </>
  );
}
