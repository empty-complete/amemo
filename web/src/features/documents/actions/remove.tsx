// «Убрать» for the chosen documents (lit-17b): the question, then the cards leave circulation and the text of their
// pages is forgotten. Copies and held bytes are not touched and do not stop it; records citing a document do.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { RemoveDialog } from "../RemoveDialog";
import type { ActionProps } from "../SelectionBar";

/** Place in the bar: «Верно» 1, «Хранить копию» 2 (lit-10a), «Убрать» 3, «Удалить» 4; later parts take 5 and on. */
export const order = 3;

export function Action({ rows, done }: ActionProps) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setAsking(true)}>
        <Icon name="archive" />
        {t("docs.do.remove")}
      </Button>
      {asking && (
        <RemoveDialog
          rows={rows}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            done();
          }}
        />
      )}
    </>
  );
}
