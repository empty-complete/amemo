// Jobs with a count on the page «Документы» (lit-7): «Прочитано 214 из 3 000», «Стоп» and «Продолжить». A folder is
// read one file at a time by the service; the page asks again each second while a job runs and refreshes the list
// when it ends. A job a restart interrupted waits stopped until the person continues it. A look up of a set (lit-28)
// is named by its own count, which opens its window: the answers wait there for «Принять». It is not continued from
// here, where nothing names what would leave the computer.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { Lookup } from "./Lookup";
import "./i18n/load";

export function JobBar() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [opened, setOpened] = useState<string | null>(null);
  const jobs = useQuery({
    queryKey: ["doc-jobs"],
    queryFn: async () => data(await api.GET("/documents/jobs")),
    refetchInterval: (query) => (query.state.data?.items.some((j) => j.state === "running") ? 1000 : false),
  });
  const items = jobs.data?.items ?? [];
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
  const shown = items.filter((j) => j.state === "running" || j.state === "stopped");
  // the last finished job that could not read some files says how many, until the next job
  const last = items.find((j) => j.state !== "running" && j.state !== "stopped");
  const missed = last && last.failed > 0 ? last : undefined;
  if (!shown.length && !missed && !act.error && !opened) return null;
  const n = (v: number) => v.toLocaleString(i18n.language);
  return (
    <div className="job-bar" role="status" aria-live="polite">
      {shown.map((j) => (
        <div key={j.id} className="job-bar__row" data-state={j.state}>
          {j.kind === "lookup" ? (
            <Button size="sm" variant="ghost" onPress={() => setOpened(j.id)}>
              <Icon name="search" />
              {t("docs.lookup.asked", { done: n(j.done + j.failed), total: n(j.total ?? 0) })}
            </Button>
          ) : (
            <span>{t("docs.jobs.read", { done: n(j.done + j.failed), total: n(j.total ?? 0) })}</span>
          )}
          {j.kind === "lookup" && j.state === "stopped" ? null : j.state === "running" ? (
            <Button size="sm" variant="ghost" onPress={() => act.mutate({ id: j.id, to: "stop" })}>
              <Icon name="pause" />
              {t("docs.jobs.do.stop")}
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
      {act.error && <p role="alert">{errorText(act.error, t("chat.offline"))}</p>}
      {opened && <Lookup cards={[]} job={opened} onClose={() => setOpened(null)} />}
    </div>
  );
}
