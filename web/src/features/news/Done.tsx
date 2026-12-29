import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { MovingRows } from "../../ui/motion/RowsMove";
import { useAnew } from "../../ui/motion/useAnew";
import { groupByDay } from "../changes/group";
import { recordPath } from "../records/RecordLinks";
import { refresh, undoAnswer } from "./actions";
import { Batch, Skipped } from "./Batch";
import { useGuard, useReplacementFocus } from "./guard";
import type { S } from "./kinds";
import { Failed, Loading, More, Word } from "./parts";
import { type DoneGroup as Group, needs, type Restored, type Visit } from "./state";

const order = ["linked", "merged", "typos", "tidied"];

type Selection = { day: string; group: Group["group"] } & ({ keys: string[] } | { expected: number });
const take = async (body: { key: string } | Selection, signal: AbortSignal) =>
  data(await api.POST("/catalyst/done/undo", { body, signal }));

function useUndo() {
  const client = useQueryClient();
  return async (id: string, signal: AbortSignal) => {
    const result = await undoAnswer(id, undefined, signal);
    // Keep the receipt on screen until its group has returned to the list.
    await client.invalidateQueries({ queryKey: ["done"] });
    return result;
  };
}

function Thing({
  visit,
  index,
  day,
  row,
  group,
  all,
}: {
  visit: Visit;
  index: number;
  day: string;
  row: S["CatalystDoneRow"];
  group: Group["group"];
  all?: Restored;
}) {
  const { t } = useTranslation();
  const undo = useUndo();
  const client = useQueryClient();
  const own = visit.receipts.get(row.key)?.result;
  const result = own ?? all;
  const { run, wheel, error } = useGuard();
  const { box, keep } = useReplacementFocus();
  useAnew(box, result ? "taken" : "");
  const [first, other] = row.refs;
  if (!first) return null;
  const skipped = result?.skipped.find((i) => i.key === row.key);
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
        if (signal.aborted) return;
        keep();
        visit.receipt(row.key);
      } else {
        const out = await take({ key: row.key }, signal);
        if (signal.aborted) return;
        keep();
        visit.receipt(row.key, out, { day, group, rows: [row], index });
      }
      refresh(client);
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
      <div ref={box} className="need-actions">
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
  const { group } = entry;
  const id = `${day}/${group}`;
  const open = visit.open.has(id);
  const undo = useUndo();
  const query = useQuery({
    queryKey: ["done", day, group],
    queryFn: async ({ signal }) =>
      data(await api.GET("/catalyst/done", { params: { query: { day, group } }, signal })),
    enabled: open,
    staleTime: 0,
  });
  const offer = (list?: S["CatalystDone"]) => {
    const current = list?.days.find((d) => d.day === day)?.groups.find((g) => g.group === group);
    const rows = current?.rows ?? [];
    const n = current?.n ?? (list ? 0 : entry.n);
    const expected = rows.length === n ? { keys: rows.map((row) => row.key) } : { expected: n };
    return {
      n,
      taken: { day, group, rows },
      take: (signal: AbortSignal) => take({ day, group, ...expected }, signal),
    };
  };
  const proposal = offer(query.data);
  const active = proposal.taken.rows;
  const kept = visit.receipts.get(id)?.taken;
  const shown = [...active];
  const present = new Set(active.map((row) => row.key));
  const held = [...visit.receipts.values()].flatMap(({ taken }) =>
    taken?.day === day && taken.group === group ? [taken] : [],
  );
  for (const { rows, index } of held.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
    // A row in the first eight keeps its undo above the fold after a refresh.
    const extra = rows.filter((row) => !present.has(row.key));
    shown.splice(index ?? shown.length, 0, ...extra);
  }
  const covered = new Set(kept?.rows.map((row) => row.key));
  const seen = shown.slice(0, visit.more.has(id) ? undefined : 8);
  const heading = (
    <button className="news-line" type="button" aria-expanded={open} onClick={() => visit.toggle(id)}>
      {t(`news.${group}`)} <span>{Math.max(proposal.n, shown.length)}</span> <Icon name="down" size={14} />
    </button>
  );
  return (
    <Batch
      visit={visit}
      receipt={id}
      {...proposal}
      reload={async () => offer((await query.refetch({ throwOnError: true })).data)}
      heading={heading}
      open={open && !!active.length}
      remove={group === "linked" ? "links" : undefined}
      single={proposal.n === 1}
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
              {query.isPending && !shown.length ? (
                <Loading />
              ) : query.isError && !shown.length ? (
                <Failed retry={() => void query.refetch()} />
              ) : (
                <MovingRows order={seen.map((row) => row.key).join(" ")}>
                  {seen.map((row, index) => (
                    <Thing
                      key={row.key}
                      index={index}
                      visit={visit}
                      day={day}
                      row={row}
                      group={group}
                      all={covered.has(row.key) ? result : undefined}
                    />
                  ))}
                </MovingRows>
              )}
              {shown.length > 8 && !visit.more.has(id) && (
                <More n={shown.length - 8} onClick={() => visit.all(id)} />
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
  useSyncExternalStore(visit.subscribe, visit.snapshot);
  const open = visit.open.has("done");
  const query = useQuery({
    queryKey: ["done"],
    queryFn: async ({ signal }) => data(await api.GET("/catalyst/done", { signal })),
    enabled: open,
  });
  const entries = (query.data?.days ?? []).map((d) => ({ ...d, groups: [...d.groups] }));
  for (const { taken } of visit.receipts.values()) {
    if (!taken) continue;
    const { day, group } = taken;
    let entry = entries.find((d) => d.day === day);
    if (!entry) {
      entry = { day, groups: [] };
      entries.push(entry);
    }
    if (!entry.groups.some((g) => g.group === group)) entry.groups.push({ group, n: 0, rows: null });
  }
  const days = groupByDay(
    entries.map((d) => ({ ...d, at: `${d.day}T12:00:00` })),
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
            const groups = order.flatMap((name) => day.groups.filter((g) => g.group === name));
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
