import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { FilterChip } from "../../ui/FilterPill";
import { Unfold } from "../../ui/Fold";
import { agentName, formatTime, formatValue, isCatalyst, type ValueLike } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { MovingRows, RowsMove } from "../../ui/motion/RowsMove";
import { Swap } from "../../ui/motion/Swap";
import { RegionState } from "../../ui/RegionState";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { sentence } from "../kinds/shown";
import { Batch, Skipped } from "../news/Batch";
import { Back, Loading, More, Word } from "../news/parts";
import { type Restored, useVisit, type Visit } from "../news/state";
import { recordPath } from "../records/RecordLinks";
import { type ChangeEvent, eventAuthor, isMerge, visibleEvent } from "./event";
import { groupByDay } from "./group";
import "./changes.css";

type Since = "7" | "30" | "ever";
type Filters = { who: string; since: Since; crystal?: string; from?: string };
type Piece = { at: string; top: ChangeEvent; items: ChangeEvent[]; batch?: string; canTake: boolean };

const actor = (e: ChangeEvent) => eventAuthor(e).agent ?? "";
const model = (e: ChangeEvent) => actor(e).startsWith("model:");
const keyOf = (row: Piece) => `${row.top.type}:${row.top.id}`;
const batch = (e: ChangeEvent) => (model(e) && e.type === "revision" && !e.merge ? e.changeset : undefined);

export function pieces(events: ChangeEvent[], filtered: ChangeEvent[]): Piece[] {
  const batches = new Map<string, Piece>();
  const out: Piece[] = [];
  for (const e of [...filtered].sort((a, b) => b.at.localeCompare(a.at))) {
    const id = batch(e);
    const group = id && batches.get(id);
    if (group) {
      group.items.push(e);
      continue;
    }
    const row = { at: e.at, top: e, items: [e], batch: id, canTake: false };
    if (id) batches.set(id, row);
    out.push(row);
  }
  for (const [id, row] of batches) {
    // A revert affects the entire changeset, even when the time range or a filter hid a part.
    row.canTake =
      row.items.length > 1 &&
      row.items.every((e) => e.whole_batch) &&
      events.filter((e) => e.changeset === id && e.type === "revision").length === row.items.length;
  }
  // Show the latest change in the filtered period. A batch keeps all its records and its own undo.
  const seen = new Set<string>();
  return out.filter(({ top, items }) => {
    const ref = top.ref ?? top.src;
    if (!ref || items.length > 1) return true;
    if (seen.has(ref)) return false;
    seen.add(ref);
    return true;
  });
}

export function what(e: ChangeEvent, t: TFunction, lang: string) {
  if (isMerge(e)) return t("news.mergeOne");
  if (e.type === "status") return t(e.returned ? "news.backRecord" : "news.awayRecord");
  if (e.type === "review") return t(e.review_state === "accepted" ? "news.acceptedEdit" : "news.refusedEdit");
  if (e.type === "link_created") return t("news.newLink");
  if (e.type === "link_retired") return t("news.oldLink");
  if (e.type === "folder") return t("news.newFolder");
  if (e.revision === 1) return t("news.oneNew");
  // A JSON diff carries the whole array even when just one measurement changed.
  const val = e.changes?.find((c) => c.path === "/content/values");
  const before = val?.before;
  const after = val?.after;
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    const changed = before.flatMap((v: ValueLike, i) => {
      const was = formatValue(v, lang);
      const now = formatValue(after[i], lang);
      return was && now && was !== now ? [was + " → " + now] : [];
    });
    if (changed.length === 1 && changed[0]) return changed[0];
  }
  const fields = e.changes?.map((c) => c.path.split("/")[1]).filter(Boolean) ?? [];
  const names = fields.map((f) => t(`news.${f}`, { defaultValue: t("news.edited") }));
  return sentence([...new Set(names)].join(", "), lang) || t("news.edited");
}

function RecordLink({ event, skip }: { event: ChangeEvent; skip?: string }) {
  const { t, i18n } = useTranslation();
  return (
    <Link className="change-link" {...recordPath(event.ref ?? event.src ?? "")} data-tip="">
      <span data-name="">{event.label || event.ref || event.src}</span>
      <span>{skip ? <Skipped code={skip} /> : what(event, t, i18n.language)}</span>
      <Icon name="chev" size={14} />
    </Link>
  );
}

function Line({ row, name, live, visit }: { row: Piece; name: string; live: boolean; visit: Visit }) {
  const { t, i18n } = useTranslation();
  const { top, items, batch } = row;
  const id = `change/${batch ?? top.id}`;
  const open = visit.open.has(id);
  const all = visit.more.has(id);
  const many = items.length > 1;
  const added = items.filter((e) => e.revision === 1).length;
  const newly = added === items.length;
  const label = newly ? "news.created" : added ? "news.mixed" : "news.edits";
  const heading = many ? (
    <button className="news-line" type="button" aria-expanded={open} onClick={() => visit.toggle(id)}>
      {t(label)} <span>{items.length}</span> <Icon name="down" size={14} />
    </button>
  ) : (
    <RecordLink event={top} />
  );
  const params = { path: { id: batch ?? "" } };
  const take = async (signal: AbortSignal): Promise<Restored> => {
    const res = data(await api.POST("/changesets/{id}/revert", { params, body: {}, signal }));
    return {
      undone: res.retired.length + res.restored.length + res.declined.length,
      skipped: res.skipped.map(({ ref }) => ({ ref, key: ref, code: "changed_since" })),
      undo: res.undoable ? batch : null,
    };
  };
  const undo = async (_id: string, signal: AbortSignal): Promise<Restored> => {
    const res = data(await api.POST("/changesets/{id}/revert/undo", { params, signal }));
    return { undone: res.undone, skipped: res.skipped.map((s) => ({ ...s, key: s.ref })) };
  };
  return (
    <Batch
      visit={visit}
      receipt={id}
      heading={heading}
      open={live && row.canTake}
      n={items.length}
      remove={newly ? "records" : undefined}
      mixed={newly ? 0 : added}
      take={take}
      undo={undo}
    >
      {(title, actions, result) => (
        <li className="change">
          <time dateTime={top.at}>{formatTime(top.at, i18n.language)}</time>
          <span className="change-name" data-tip="">
            {name}
          </span>
          <div className="change-title">{title}</div>
          <span className="change-crystal" data-tip="">
            {top.crystal?.name}
          </span>
          {live && actions}
          <Unfold open={open}>
            <ul>
              {items.slice(0, all ? undefined : 8).map((e) => (
                <li key={e.id}>
                  <RecordLink event={e} skip={result?.skipped.find((s) => s.ref === e.ref)?.code} />
                </li>
              ))}
            </ul>
            {!all && items.length > 8 && <More n={items.length - 8} onClick={() => visit.all(id)} />}
          </Unfold>
        </li>
      )}
    </Batch>
  );
}

export function ChangesPage({ who, since, crystal, from }: Filters) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { visit } = useVisit(from);
  const chips = useRef<HTMLDivElement>(null);
  const after = useMemo(() => {
    if (since === "ever") return;
    return new Date(Date.now() - Number(since) * 86_400_000).toISOString().slice(0, 13).concat(":00:00Z");
  }, [since]);
  const list = useQuery(q.changes({ who: "all", since: after, crystal }));
  const me = useQuery(q.session()).data;
  const places = useQuery(q.crystals()).data?.crystals ?? [];
  const events = (list.data?.events ?? []).filter((e) => visibleEvent(e) && !isCatalyst(actor(e)));
  const mine = (e: ChangeEvent) => actor(e) === me?.agent;
  const name = (e: ChangeEvent) =>
    mine(e) ? t("news.you") : agentName(actor(e), i18n.language, model(e) ? null : eventAuthor(e).person);
  const people = new Map(
    events.filter((e) => !model(e) && !mine(e) && actor(e)).map((e) => [actor(e), name(e)] as const),
  );
  const filtered = events.filter((e) => {
    if (crystal && e.crystal?.id !== crystal) return false;
    if (who === "all") return true;
    if (who === "model") return model(e);
    return who === "person" ? mine(e) : actor(e) === who;
  });
  const days = groupByDay(pieces(events, filtered), new Date(), i18n.language, {
    today: t("changes.today"),
    yesterday: t("changes.yesterday"),
  });
  const set = (patch: Partial<Filters>) =>
    void navigate({
      to: "/changes",
      search: { who, since, crystal, fromNews: from, ...patch },
      replace: true,
    });
  const authors = new Map<string, string>([
    ["person", t("news.you")],
    ["model", t("news.agents")],
    ...people,
  ]);
  const crystals = new Map(places.map((c) => [c.id, c.name]));
  const times = new Map<Since, string>([
    ["7", t("changes.d7")],
    ["30", t("changes.d30")],
    ["ever", t("changes.ever")],
  ]);
  function options<T extends string>(
    map: Map<T, string>,
    current: string | undefined,
    pick: (id: T) => void,
  ) {
    return [...map].map(([id, label]) => ({ id, label, checked: current === id, run: () => pick(id) }));
  }
  const filters: MenuRow[] = [
    { id: "who", label: t("news.by"), step: options(authors, who, (who) => set({ who })) },
    {
      id: "crystal",
      label: t("news.place"),
      step: options(crystals, crystal, (crystal) => set({ crystal })),
    },
    { id: "since", label: t("news.when"), step: options(times, since, (since) => set({ since })) },
  ];
  const chip = (title: string, value: string | undefined, clear: Partial<Filters>) =>
    value && <FilterChip onRemove={() => set(clear)}>{title ? `${title}: ${value}` : value}</FilterChip>;
  const count = new Set(filtered.map((e) => e.ref ?? e.src)).size;
  const retry = () => void list.refetch();
  return (
    <section className="news-page changes" aria-labelledby="ch-title">
      <div className="news-pair sheet-head">
        <Back from={from} />
        <h1 id="ch-title">{t("changes.title")}</h1>
        <StepMenu
          className="crysel__btn uifilter__btn change-filter"
          label={t("news.filters")}
          rows={() => filters}
        >
          <Icon name="funnel" size={14} /> {t("news.filters")}
        </StepMenu>
      </div>
      <div ref={chips} className="change-chips">
        <RowsMove list={chips} order={[who, crystal, since].join(" ")} />
        {chip(t("news.by"), authors.get(who), { who: "all" })}
        {crystal && chip("", crystals.get(crystal), { crystal: undefined })}
        {since !== "7" && chip(t("news.when"), times.get(since), { since: "7" })}
      </div>
      {list.isError && list.data && (
        <div className="news-pair" role="alert">
          {t("news.lost")}
          <Word label={t("news.retry")} onClick={retry} />
        </div>
      )}
      {list.isPending ? (
        <Loading count={5} />
      ) : list.isError && !list.data ? (
        <RegionState state="error" message={t("news.load")} retry={retry} />
      ) : !days.length ? (
        <RegionState
          state="empty"
          text={t("news.nothing")}
          action={{
            label: t("news.reset"),
            onPress: () => set({ who: "all", since: "7", crystal: undefined }),
          }}
        />
      ) : (
        <>
          <div className="change-count">
            {since === "7" && `${times.get(since)} · `}
            <Swap>{t("news.records", { count })}</Swap>
          </div>
          {days.map((day) => (
            <section key={day.key} aria-label={day.title}>
              <h2 className="news-day">{day.title}</h2>
              <MovingRows order={day.events.map(keyOf).join(" ")}>
                {day.events.map((row) => (
                  <Line
                    key={keyOf(row)}
                    visit={visit}
                    row={row}
                    name={name(row.top)}
                    live={!!me?.agent.startsWith("person:") && me.can_write !== false && !list.isError}
                  />
                ))}
              </MovingRows>
            </section>
          ))}
        </>
      )}
    </section>
  );
}
