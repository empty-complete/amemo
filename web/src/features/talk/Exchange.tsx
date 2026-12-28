// One question and all that came of it: his bubble, a card, or both.
import { lazy, memo, Suspense } from "react";
import { GroupingProposal } from "../chat/GroupingProposal";
import { cardOf, isDeed, isNote, overOf, useCard } from "./cards";
import { Deed } from "./Deed";
import { Hidden, His } from "./His";
import { JobRow } from "./JobRow";
import { Mine } from "./Mine";
import { NoteCard } from "./NoteCard";
import type { Job, Row } from "./rows";
import { StatsTable } from "./StatsTable";
import { SLOT } from "./sent";
import { useTools } from "./tools";

const DuplicatePairs = lazy(() =>
  import("../chat/DuplicatePairs").then((m) => ({ default: m.DuplicatePairs })),
);

export const Exchange = memo(function Exchange({
  row,
  last,
  begun,
  jobs,
  text,
}: {
  row: Row;
  last: boolean;
  /** The work of the row before is this one; or: the work this row offers runs below. */
  begun: boolean;
  jobs: readonly Job[];
  /** What he has written so far. */
  text?: string;
}) {
  const { profile, put } = useTools();
  const own = useCard(row.id);
  if (row.kind === "job") return <JobRow row={row} job={row.job} jobs={jobs} last={last} told={begun} />;
  const turn = row.kind === "turn" ? row.turn : null;
  const card = turn && !turn.withheld ? cardOf(turn, own) : null;
  // A note and a check each speak for themselves on their card.
  const alone = isNote(turn?.offer) || turn?.offer?.how === "check";
  const words = turn?.answer ?? text;
  // of the last answer his own icons do the deeds of the menu, unless something stands under it
  const menu = !last || (!!turn && overOf(turn));
  const { statistics, duplicates, grouping } = turn ?? {};
  return (
    <>
      <Mine row={row} last={last} answering={!!text} />
      {turn?.withheld ? (
        <Hidden row={row} />
      ) : (
        words &&
        !alone && (
          <His row={row} turn={turn} text={words} last={last} menu={menu}>
            {statistics && <StatsTable stats={statistics} />}
          </His>
        )
      )}
      {turn && !turn.withheld && (
        <>
          {!!duplicates?.length && (
            <div className="tdeed">
              <Suspense fallback={null}>
                <DuplicatePairs pairs={duplicates} />
              </Suspense>
            </div>
          )}
          {grouping && (
            <div className="tdeed">
              <GroupingProposal turn={turn} group={grouping} slot={SLOT} profile={profile} onApplied={put} />
            </div>
          )}
          {card && <NoteCard turn={turn} card={card} />}
          {isDeed(turn.offer) && <Deed turn={turn} begun={begun} />}
        </>
      )}
    </>
  );
});
