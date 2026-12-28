// The tools of the page of a record (FINAL 2.4): the pencil and «⋯»; while one writes «Готово» alone, and over a shared
// text or a comparison the pencil, which closes them.
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { IconButton, Tip } from "../../ui/IconButton";
import { MOD } from "../../ui/platform";
import { preloadEditor } from "./turn";
import "./i18n/load";

export function Tools({
  writes,
  shut,
  editing,
  finishing,
  opening,
  onToggle,
  children,
}: {
  /** This person writes such records here: without it there is no pencil at all. */
  writes: boolean;
  /** It cannot be changed just now. */
  shut: boolean;
  editing: boolean;
  /** «Готово» writes what is typed; without it the pencil only closes a shared text or a comparison. */
  finishing: boolean;
  /** The pencil waits for one's own save. */
  opening: boolean;
  onToggle: () => void;
  /** «⋯». */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  if (finishing)
    return (
      <Tip text={`${t("page.done")} ${MOD}E`}>
        <Button className="pillbtn rec__done" onPress={onToggle}>
          {t("page.done")}
        </Button>
      </Tip>
    );
  return (
    <>
      {(writes || editing) && (
        <IconButton
          icon="pencil"
          label={t("page.edit")}
          aria-pressed={editing || undefined}
          isDisabled={shut && !editing}
          isPending={opening}
          onHoverStart={preloadEditor}
          onPress={onToggle}
        />
      )}
      {!editing && children}
    </>
  );
}
