import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";
import { dayText } from "../../ui/format";
import { Card } from "./Card";
import { asks, ResourceDecision } from "./ResourceDecision";

/** Decisions of jobs that wait for the person, in the chat that the crystal opens: not only in Settings. A deep
 *  revision answers in its report, and the open conversation answers its own jobs, so both are left out. The list
 *  shares the crystal's request (same key), so it costs no extra poll. */
export function PendingDecisions({ scope, thread }: { scope: unknown[]; thread: string | null }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const key = [CRYSTAL_JOBS, ...scope];
  const pending = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/jobs")),
    retry: false,
  });
  const jobs = (pending.data?.jobs ?? []).filter(
    (job) => job.intent !== "deep_revision" && (!thread || job.thread !== thread) && asks(job),
  );
  if (!jobs.length) return null;
  return (
    <li className="chat-turn chat-turn--pending">
      <section aria-label={t("dialogue.pending_decisions")}>
        {jobs.map((job) => (
          <Card key={job.id}>
            <ResourceDecision
              job={job}
              title={[
                // a command («/research») is no title: the job's kind names it
                (job.message && !job.message.startsWith("/") ? job.message : null) ||
                  t(`dialogue.job_kind.${job.intent}`, { defaultValue: t("dialogue.job_kind.chat") }),
                job.created &&
                  dayText(job.created * 1000, i18n.language, {
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
              ]
                .filter(Boolean)
                .join(" · ")}
              refresh={() => void client.invalidateQueries({ queryKey: key })}
            />
          </Card>
        ))}
      </section>
    </li>
  );
}
