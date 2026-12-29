// Long work of Catalyst in the talk: his cloud while it runs, then what came of it as a card under the question.
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useRef } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { launchWords } from "../chat/context";
import { asks, messageTitle, stateText } from "../chat/jobState";
import { remark } from "../write/submitQueue";
import { endJob, GOING, jobsKey } from "./api";
import { Bubble, Says } from "./Bubble";
import { Mine } from "./Mine";
import type { Job, Row } from "./rows";
import { useTools } from "./tools";

const JobResult = lazy(() => import("../chat/JobResult"));

export function JobRow({
  row,
  job,
  jobs,
  last,
  told,
}: {
  row: Row;
  job: Job;
  jobs: readonly Job[];
  last: boolean;
  /** The question before it was the wish for this very work: it is not said twice. */
  told: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { person, thread, off } = useTools();
  const refresh = () => void qc.invalidateQueries({ queryKey: jobsKey(person, thread) });
  const sorry = (error: unknown) => remark(errorText(error, t("region.offline")), true);
  const runs = GOING.includes(job.job.state) && !asks(job.job);
  // what comes of it while one looks rises under the question
  const live = useRef(runs);
  return (
    <>
      {!told && (
        <Mine row={row} last={last} words={messageTitle(t, job.message)} answering={!!job.job.report} />
      )}
      {!runs || job.job.report ? (
        <div className={live.current ? "tdeed comes" : "tdeed"}>
          <Suspense fallback={null}>
            <JobResult
              row={row}
              item={job}
              jobs={jobs}
              owner={person}
              thread={thread ?? ""}
              refresh={refresh}
              onEdit={() => launchWords(person, job.message)}
            />
          </Suspense>
        </div>
      ) : (
        // the last one he tells himself, and it is stopped at the field; without a program there is neither
        (!last || off) && (
          <Bubble row={row} menu={false} muted>
            <Says
              act={
                <IconButton
                  className="tic"
                  icon="stop"
                  label={t("talk.stop")}
                  placement="top"
                  onPress={() => endJob(job).then(refresh, sorry)}
                />
              }
            >
              {stateText(t, job.job.state, job.job.proposal)}
            </Says>
          </Bubble>
        )
      )}
    </>
  );
}
