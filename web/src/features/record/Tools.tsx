// The tools of the page of a record (FINAL 2.4): the pencil and «⋯»; while one writes «Готово» alone. Where the typed
// text may not be written any more, «Сохранить у себя» stands in the place of both (FINAL 21).
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { shortcuts } from "../../app/shortcuts";
import { IconButton, Tip } from "../../ui/IconButton";
import { preloadEditor } from "./turn";
import "./i18n/load";

/** What can be done with a text that may not go where it was typed. */
export interface Way {
  word: string;
  /** What it will do, in its hint. */
  hint?: string;
  busy?: boolean;
  run: () => void;
}

export function Tools({
  writes,
  shut,
  editing,
  finishing,
  opening,
  way,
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
  /** One may not write there any more, in writing and after it: there is no «Готово» and no pencil. */
  way?: Way | null;
  onToggle: () => void;
  /** «⋯». */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const first = useRef<HTMLButtonElement>(null);
  const wrote = useRef(finishing);
  useEffect(() => {
    // the editor goes and takes the focus with it
    const lost = wrote.current && !finishing && document.activeElement === document.body;
    if (lost) first.current?.focus({ preventScroll: true });
    wrote.current = finishing;
  }, [finishing]);
  // Ctrl+Enter pressed twice ends the writing, and then falls on the pencil that has just got the focus. Ctrl may be
  // let go before Enter: how the press began decides.
  const chord = useRef(false);
  // the title leaves the place of a longer button free (page.css)
  const word = way?.word;
  const more = !!children;
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the width of the tools hangs on
  useLayoutEffect(() => {
    const tools = word ? first.current?.closest<HTMLElement>(".rec__tools") : null;
    const page = tools?.closest<HTMLElement>(".rec__page");
    if (!tools || !page) return;
    page.style.setProperty("--way", `${tools.offsetWidth}px`);
    return () => void page.style.removeProperty("--way");
  }, [word, more]);
  if (way) {
    const button = (
      <Button ref={first} className="pillbtn rec__done" isPending={way.busy} onPress={way.run}>
        {way.word}
      </Button>
    );
    return (
      <>
        {way.hint ? <Tip text={way.hint}>{button}</Tip> : button}
        {children}
      </>
    );
  }
  if (finishing)
    return (
      <Tip text={shortcuts.save.keys} isDisabled={window.matchMedia?.("(pointer: coarse)").matches}>
        <Button className="pillbtn rec__done" onPress={onToggle}>
          {t("page.done")}
        </Button>
      </Tip>
    );
  return (
    <>
      {(writes || editing) && (
        <IconButton
          ref={first}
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
