// A card the person has put away: one grey line in its place, and the way back.
import { type RefObject, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { shut } from "./edge";

export function Old({
  words,
  tall,
  back,
}: {
  words: string;
  /** How high the card was, when it has gone just now (useTall). */
  tall: RefObject<number>;
  back: () => void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    shut(box.current, tall.current);
    tall.current = 0;
  }, [tall]);
  return (
    // the line keeps its height, the box round it takes the way of the card
    <div ref={box}>
      <p className="tnote__old">
        <span>{words}</span>
        <IconButton className="tic" icon="undo" label={t("talk.note.back")} placement="top" onPress={back} />
      </p>
    </div>
  );
}
