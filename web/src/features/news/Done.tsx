import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { groupByDay } from "../changes/group";
import { recordPath } from "../records/RecordLinks";
import { refresh, undoAnswer } from "./actions";
import { Batch, type Restored, Skipped } from "./Batch";
import { useGuard } from "./guard";
import type { S } from "./kinds";
import { Failed, Loading, More, Word } from "./parts";
import { needs, type Visit } from "./state";

type Group = S["CatalystDone"]["days"][number]["groups"][number];
const order = ["linked", "merged", "typos", "tidied"];

function useRestore() {
  const client = useQueryClient();
  return {
    take: async (body: { key: string } | { group: Group["group"]; day: string }, signal: AbortSignal) => {
      const result = data(await api.POST("/catalyst/done/undo", { body, signal }));
      refresh(client);
      return result;
    },
    undo: async (id: string, signal: AbortSignal) => {
      const result = await undoAnswer(id, undefined, signal);
      refresh(client);
      return result;
    },
  };
}

function Thing({
  row,
  group,
  all,
}: {
  row: S["CatalystDoneRow"];
  group: Group["group"];
  all?: Restored;
}) {
  const { t } = useTranslation();
  const { take, undo } = useRestore();
  const [own, set] = useState<Restored>();
  const result = own ?? all;
  const { run, wheel, error } = useGuard();
  const [first, other] = row.refs;
  if (!first) return null;
  const skipped = result?.skipped.find((i) => i.key === row.key || i.ref === first.ref);
  const link = group === "linked";
  const why = link
    ? `${row.rel?.label || row.rel?.code || ""}: ${other?.title ?? ""}`
    : group === "merged"
      ? t("news.was", { name: other?.title })
      : group === "tidied"
        ? t("news.layout")
        : `${row.before ?? ""} → ${row.after ?? ""}`;
  const act = () =>
    void run("one", async (signal) => {
      if (own?.undo) {
        await undo(own.undo, signal);
        if (!signal.aborted) set(undefined);
      } else {
        const out = await take({ key: row.key }, signal);
        if (!signal.aborted) set(out);
      }
    });
  return (
    <li className="news-thing">
      <Link {...recordPath(first.ref)} data-tip="">
        {first.title || first.ref}
      </Link>
      <span className="news-why">
        {error && (
          <span className="need-error" role="alert">
            {t(error)} ·{" "}
          </span>
        )}
        <span data-tip="">{why}</span>
      </span>
      <div className="need-actions">
        {skipped ? (
          <Skipped code={skipped.code} />
        ) : result ? (
          <>
            {t(link ? "news.removed" : "news.restored")}
            {own?.undo && <Word label={t("news.undo")} busy={!!wheel} onClick={act} />}
          </>
        ) : (
          <Word label={t(link ? "news.remove" : "news.back")} busy={!!wheel} onClick={act} />
        )}
      </div>
    </li>
  );
}

function Section({ day, entry, visit }: { day: string; entry: Group; visit: Visit }) {
  const { t } = useTranslation();
  const { group, n } = entry;
  const id = `${day}/${group}`;
  const open = visit.open.has(id);
  const { take, undo } = useRestore();
  const query = useQuery({
    queryKey: ["done", day, group],
    queryFn: async ({ signal }) =>
      data(await api.GET("/catalyst/done", { params: { query: { day, group } }, signal })),
    enabled: open,
    staleTime: Infinity,
  });
  const rows = query.data?.days.find((d) => d.day === day)?.groups.find((g) => g.group === group)?.rows ?? [];
  const heading = (
    <button className="news-line" type="button" aria-expanded={open} onClick={() => visit.toggle(id)}>
      {t(`news.${group}`)} <span>{n}</span> <Icon name="down" size={14} />
    </button>
  );
  return (
    <Batch
      heading={heading}
      open={open && !!rows.length}
      remove={group === "linked" ? "links" : undefined}
      n={n}
      take={(signal) => take({ day, group }, signal)}
      undo={undo}
    >
      {(title, actions, result) => (
        <>
          <div className="news-pair">
            {title}
            {actions}
          </div>
          <Unfold open={open}>
            <div className="news-indent">
              {query.isPending ? (
                <Loading />
              ) : query.isError ? (
                <Failed retry={() => void query.refetch()} />
              ) : (
                <ul>
                  {rows.slice(0, visit.more.has(id) ? undefined : 8).map((row) => (
                    <Thing key={row.key} row={row} group={group} all={result} />
                  ))}
                </ul>
              )}
              {rows.length > 8 && !visit.more.has(id) && (
                <More n={rows.length - 8} onClick={() => visit.all(id)} />
              )}
            </div>
          </Unfold>
        </>
      )}
    </Batch>
  );
}

export function Done({ visit, fresh }: { visit: Visit; fresh: number }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const open = visit.open.has("done");
  const query = useQuery({
    queryKey: ["done"],
    queryFn: async ({ signal }) => data(await api.GET("/catalyst/done", { signal })),
    enabled: open,
  });
  const days = groupByDay(
    (query.data?.days ?? []).map((d) => ({ ...d, at: `${d.day}T12:00:00` })),
    new Date(),
    i18n.language,
    { today: t("changes.today"), yesterday: t("changes.yesterday") },
  );
  const marked = useRef(false);
  useEffect(() => {
    if (!open) marked.current = false;
    if (!open || !query.isSuccess || !fresh || marked.current) return;
    marked.current = true;
    void api.POST("/catalyst/done/seen").then(
      () => client.invalidateQueries({ queryKey: needs.queryKey }),
      () => undefined,
    );
  }, [open, query.isSuccess, fresh, client]);
  const toggle = () => visit.toggle("done");
  return (
    <>
      <button className="news-line" type="button" aria-expanded={open} onClick={toggle}>
        {t("news.done")} {fresh > 0 && <span>{fresh}</span>} <Icon name="down" size={14} />
      </button>
      <Unfold open={open}>
        <div className="news-indent">
          {query.isPending && <Loading />}
          {query.isError && <Failed retry={() => void query.refetch()} />}
          {days.map(({ key, title, events }) => {
            const day = events[0];
            if (!day) return null;
            const groups = order.flatMap((name) => day.groups.filter((g) => g.group === name && g.n));
            return groups.length ? (
              <div key={key}>
                <h2 className="news-day">{title}</h2>
                {groups.map((entry) => (
                  <Section key={entry.group} entry={entry} day={day.day} visit={visit} />
                ))}
              </div>
            ) : null;
          })}
        </div>
      </Unfold>
    </>
  );
}
