import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Bubble, Says } from "./Bubble";
import { Clock } from "./Clock";
import { SentFiles } from "./Files";
import { questionOf, type Row, spoken } from "./rows";
import { lostFile, seenFiles } from "./sent";
import { stateOf } from "./states";
import { useTools } from "./tools";
import { timeOf } from "./when";

/** The files a question goes with, also when it is asked again. */
export function filesOf(row: Row) {
  if (row.kind === "sent") return row.sent.files;
  return seenFiles(
    row.kind === "turn" ? row.turn.files : row.kind === "asked" ? row.asked.files : row.job.files,
  );
}

/** My words. A question without an answer says so in place of its time once it is not the last. */
export function Mine({ row, last, words }: { row: Row; last: boolean; words?: string }) {
  const { t, i18n } = useTranslation();
  const tools = useTools();
  const files = filesOf(row);
  const [fresh] = useState(row.kind === "sent");
  const state = stateOf(row);
  const unsent = state.is === "unsent";
  const thinks = state.is === "thinks";
  // the room of the clock stays when the time comes in its place: no word goes to another line
  const timed = useRef(false);
  timed.current ||= thinks;
  const lonely = unsent || (!last && state.is !== "done" && !thinks);
  const again = !lostFile(files) && (
    <IconButton
      className="tic"
      icon="refresh"
      label={t("talk.retry")}
      placement="top"
      isDisabled={!tools.free}
      onPress={() => tools.again(row)}
    />
  );
  return (
    <Bubble row={row} mine fresh={fresh} menu={row.kind !== "job"}>
      {/* pictures that went once more with it stand at the question before */}
      <SentFiles files={files.filter((file) => !file.repeated)} />
      <p className="tbub__mine" data-own-line={lonely || undefined} data-timed={timed.current || undefined}>
        {words ?? spoken(questionOf(row))}
      </p>
      {lonely ? (
        <span className="tbub__no">
          <Says bad={unsent} alert={unsent} act={again}>
            {t(unsent ? "talk.not_sent" : "talk.no_answer")}
          </Says>
        </span>
      ) : (
        <>
          {thinks && <Clock since={state.since} />}
          {row.at && (
            <time className={thinks ? "sr-only" : "tbub__time"}>{timeOf(row.at, i18n.language)}</time>
          )}
        </>
      )}
    </Bubble>
  );
}
