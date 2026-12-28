// The tools of the page of a record (FINAL 2.4): the pencil and «⋯»; while one writes «Готово» alone.
import { type ReactNode, useEffect, useRef } from "react";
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
  /** The editor is here: «Готово» writes what is typed. */
  finishing: boolean;
  /** The pencil waits for one's own save, or for the text one is to write over. */
  opening: boolean;
  onToggle: () => void;
  /** «⋯». */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const pencil = useRef<HTMLButtonElement>(null);
  const wrote = useRef(finishing);
  useEffect(() => {
    // the editor goes and takes the focus with it
    const lost = wrote.current && !finishing && document.activeElement === document.body;
    if (lost) pencil.current?.focus({ preventScroll: true });
    wrote.current = finishing;
  }, [finishing]);
  // Ctrl+Enter pressed twice ends the writing, and then falls on the pencil that has just got the focus. Ctrl may be
  // let go before Enter: how the press began decides.
  const chord = useRef(false);
  if (finishing)
    return (
      <Tip text={`${MOD}Enter`}>
        <Button className="pillbtn rec__done" onPress={onToggle}>
          {t("page.done")}
        </Button>
      </Tip>
    );
  return (
    <>
      {(writes || editing) && (
        <IconButton
          ref={pencil}
          icon="pencil"
          label={t("page.edit")}
          aria-pressed={editing || undefined}
          isDisabled={shut && !editing}
          isPending={opening}
          onHoverStart={preloadEditor}
          onPressStart={(e) => {
            chord.current = e.pointerType === "keyboard" && (e.ctrlKey || e.metaKey);
          }}
          onPress={() => {
            if (!chord.current) onToggle();
          }}
        />
      )}
      {!editing && children}
    </>
  );
}
