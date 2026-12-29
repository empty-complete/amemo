// Jobs with a count on the page «Документы» (lit-7): «Прочитано 214 из 3 000», «Стоп» and «Продолжить». A folder is
// read one file at a time by the service; the page asks again each second while a job runs and refreshes the list
// when it ends. A job a restart interrupted waits stopped until the person continues it. A look up of a set (lit-28)
// is named by its own count, which opens its window: the answers wait there for «Принять», also after it ended, until
// «Убрать». It is not continued from here, where nothing names what would leave the computer: its window does that.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { RowsMove, shortOrder } from "../../ui/motion/RowsMove";
import { remark } from "../write/submitQueue";
import { jobUndo } from "./jobUndo";
import { Lookup } from "./Lookup";
import "./i18n/load";

type Props = { folder?: string; children?: (working: boolean) => ReactNode };

export function JobBar({ folder, children }: Props) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [opened, setOpened] = useState<string | null>(null);
  const jobs = useQuery({
    queryKey: ["doc-jobs"],
    queryFn: async () => data(await api.GET("/documents/jobs")),
    refetchInterval: (query) => (query.state.data?.items.some((j) => j.state === "running") ? 1000 : false),
  });
  const items = jobs.data?.items ?? [];
  const folders = useRef(new Set<string>());
  useEffect(() => {
    if (folder) folders.current.add(folder);
  }, [folder]);
  useEffect(() => {
    for (const job of jobs.data?.items ?? []) {
      if (job.kind !== "folder") continue;
      if (job.state === "running") folders.current.add(job.id);
      if (job.finished_at && job.state !== "failed" && folders.current.delete(job.id)) {
        if (job.added) jobUndo(job.id, t("docs.page.added", { count: job.added }), t, client);
        else if (job.done) remark(t("docs.page.known"));
        else if (!job.failed) remark(t("docs.page.added", { count: 0 }));
      }
    }
  }, [jobs.data, client, t]);
  const running = items.filter((j) => j.state === "running").length;
  const before = useRef(running);
  const updated = jobs.dataUpdatedAt;
  useEffect(() => {
    // a job ended or moved on: the list of documents shows what it added
    if (updated && (running !== before.current || running))
      void client.invalidateQueries({ queryKey: ["documents"] });
    before.current = running;
  }, [running, client, updated]);
  const act = useMutation({
    mutationFn: async ({ id, to }: { id: string; to: "stop" | "continue" }) =>
      data(
        to === "stop"
          ? await api.POST("/documents/jobs/{id}/stop", { params: { path: { id } } })
          : await api.POST("/documents/jobs/{id}/continue", { params: { path: { id } } }),
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["doc-jobs"] }),
  });
  const away = useMutation({
    mutationFn: async (job: string) =>
      data(await api.POST("/documents/lookup", { body: { job, close: true } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["doc-jobs"] }),
  });
  // a finished look up of a set waits here with its answers until «Принять» or «Убрать» (documents-pages-3); one card
  // is answered in its own window
  const answered = items.find(
    (j) => j.kind === "lookup" && (j.state === "done" || j.state === "failed") && (j.total ?? 0) > 1,
  );
  const shown = [
    ...items.filter((j) => j.state === "running" || (j.state === "stopped" && !j.finished_at)),
    ...(answered ? [answered] : []),
  ];
  // the last finished job that could not read some files says how many, until the next job
  const last = items.find((j) => j.kind !== "lookup" && j.state !== "running" && j.state !== "stopped");
  const missed = last && last.failed > 0 ? last : undefined;
  const bar = useRef<HTMLDivElement>(null);
  const order = shortOrder(shown, (j) => j.id, Number(!!missed) + Number(!!(act.error ?? away.error)));
  const n = (v: number) => v.toLocaleString(i18n.language);
  const rows =
    shown.length || missed || act.error || opened ? (
      <div ref={bar} className="job-bar" role="status" aria-live="polite">
        {order !== null && <RowsMove list={bar} order={order} />}
        {shown.map((j) => (
          <div key={j.id} className={j.kind === "folder" ? "docs-task" : "job-bar__row"} data-state={j.state}>
            {j.kind === "lookup" ? (
              <Button size="sm" variant="ghost" onPress={() => setOpened(j.id)}>
                <Icon name="search" />
                {t("docs.lookup.asked", { done: n(j.done + j.failed), total: n(j.total ?? 0) })}
              </Button>
            ) : (
              <span className="docs-progress">
                {j.kind === "folder" && (
                  <>
                    {j.folder ? t("docs.jobs.folder", { name: j.folder }) : t("docs.jobs.adding")}
                    <progress
                      aria-label={t("docs.jobs.adding")}
                      value={j.total ? j.done + j.failed : undefined}
                      max={j.total || undefined}
                    />
                  </>
                )}
                {t("docs.jobs.read", { done: n(j.done + j.failed), total: n(j.total ?? 0) })}
              </span>
            )}
            {j.kind === "lookup" && j.state !== "running" ? (
              <Button size="sm" variant="ghost" isPending={away.isPending} onPress={() => away.mutate(j.id)}>
                <Icon name="cross" />
                {t("docs.do.remove")}
              </Button>
            ) : j.state === "running" ? (
              <Button size="sm" variant="outline" onPress={() => act.mutate({ id: j.id, to: "stop" })}>
                {t("docs.care.stop")}
              </Button>
            ) : (
              <Button size="sm" variant="secondary" onPress={() => act.mutate({ id: j.id, to: "continue" })}>
                <Icon name="refresh" />
                {t("docs.jobs.do.continue")}
              </Button>
            )}
          </div>
        ))}
        {missed && (
          <div className="job-bar__row" data-state={missed.state}>
            <span>{t("docs.jobs.failed", { count: missed.failed })}</span>
          </div>
        )}
        {(act.error ?? away.error) && (
          <p role="alert">{errorText(act.error ?? away.error, t("chat.offline"))}</p>
        )}
      </div>
    ) : null;
  return (
    <>
      {rows}
      {children?.(!jobs.isSuccess || running > 0 || act.isPending)}
      <Leaving>{opened && <Lookup cards={[]} job={opened} onClose={() => setOpened(null)} />}</Leaving>
    </>
  );
}
