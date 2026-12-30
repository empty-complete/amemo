import { Button } from "@heroui/react";
import { useExitAnimation } from "@react-aria/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { q } from "../../api/queries";
import { migrationQuery } from "../../api/queries/migrations";
import { refreshTeam, remoteApi } from "../../api/queries/team";
import { Sign } from "../../ui/InfoTip";
import { desktop, updateNow } from "../../ui/desktop";
import { Icon, type IconName } from "../../ui/icons";
import { useHeld } from "../../ui/motion/useHeld";
import { checkCloud, cloudAccess } from "../cloud/api";
import { useSavedRunId } from "../crystals/savedRun";
import { settingsWindow } from "../settings/store";
import type { Crystal } from "../team/state";
import { canInstall, readMessage, type UpdateStatus, useUpdateActions, useUpdates } from "../updates/updates";
import { usePoint } from "./points";
import { Meter, type Place, Row, SmallWindow, toKeeper } from "./SmallWindow";
import { type Entry, rank, words } from "./troubleRows";

// The twenty seconds belong to one uninterrupted loss of contact with one crystal.
function useOffline(crystals: Crystal[]) {
  const ids = crystals
    .filter((c) => c.remote?.state === "offline" && c.remote.sync)
    .map((c) => c.id)
    .sort()
    .join(",");
  const since = useRef(new Map<string, number>());
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const next = new Map<string, number>();
    const start = Math.max(now, Date.now());
    let wait = Infinity;
    for (const id of ids ? ids.split(",") : []) {
      const end = since.current.get(id) ?? start + 20_000;
      next.set(id, end);
      if (end > start) wait = Math.min(wait, end - start);
    }
    since.current = next;
    if (!Number.isFinite(wait)) return;
    const timer = setTimeout(() => tick(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [ids, now]);
  return (id: string) => (since.current.get(id) ?? Infinity) <= now;
}

type Answer = "busy" | "watch" | "done" | "failed";
type Reply = { entry: Entry; answer: Answer; reason?: string };

function useTrouble(local: boolean, open: boolean) {
  const qc = useQueryClient();
  const list = useQuery({ ...q.crystals(), refetchInterval: 30_000, retry: false });
  const crystals = list.data?.crystals ?? [];
  const offline = useOffline(crystals);
  const cloud = useQuery({
    ...cloudAccess,
    enabled: local,
    staleTime: 60_000,
    refetchInterval: ({ state: { data } }) => (!data?.enabled ? false : data.state === "on" ? 30_000 : 5_000),
  }).data;
  const id = useSavedRunId();
  const run = useQuery({ ...migrationQuery(id ?? ""), enabled: !!id, retry: false }).data;
  const point = usePoint();
  const updates = useUpdates();
  const actions = useUpdateActions();
  const s = updates.data;
  const rolled = s?.rolled_back && (!s.latest || s.latest.version === s.rolled_back.version);
  const entries: Entry[] = [];
  for (const crystal of crystals) {
    const order = crystal.remote && rank(crystal.remote);
    if (!order || ((order === 4 || order === 7) && !offline(crystal.id))) continue;
    entries.push({ id: crystal.id, order, crystal });
  }
  if (s?.state === "failed" || rolled)
    entries.push({ id: "update", order: 3, version: s?.rolled_back?.version ?? s?.latest?.version });
  else if (s?.state === "available" && s.latest && (desktop() || canInstall(s)))
    entries.push({ id: "update", order: 9, version: s.latest.version });
  if (local && cloud?.enabled && cloud.state === "error") entries.push({ id: "cloud", order: 5 });
  if (run?.state === "running" && !entries.some((e) => e.id === run.crystal.id))
    entries.push({ id: run.crystal.id, order: 8, moving: run });
  if (point) entries.push({ id: `point:${point.id}`, order: 10, point });

  // Keep the row, including its button, until the answer has been seen.
  const [replies, setReplies] = useState<Record<string, Reply>>({});
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);
  const reply = useCallback((entry: Entry, answer: Answer, reason?: string) => {
    setReplies((old) => ({ ...old, [entry.id]: { entry, answer, reason } }));
    if (answer !== "done") return;
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setReplies((old) => {
        const next = { ...old };
        delete next[entry.id];
        return next;
      });
    }, 1200);
    timers.current.add(timer);
  }, []);
  const updateReply = useCallback(
    (entry: Entry, result: UpdateStatus) => {
      const { state, current, rolled_back: rollback, message } = result;
      if (state === "installing" || state === "checking") return reply(entry, "watch");
      const installed =
        state === "ready" || state === "restarting" || (state === "idle" && current === entry.version);
      const reason = rollback?.version === entry.version ? rollback?.reason : undefined;
      if (installed && !reason) return reply(entry, "done");
      reply(entry, "failed", reason || readMessage(message, result.backup_issue).raw);
    },
    [reply],
  );
  const watching = replies.update?.answer === "watch" ? replies.update.entry : null;
  useEffect(() => {
    if (!watching || !s || qc.getQueryData<UpdateStatus>(["updates"])?.state !== s.state) return;
    if (updates.isError) return reply(watching, "failed");
    if (s.state === "installing" || s.state === "checking") return;
    updateReply(watching, s);
  }, [watching, s, updateReply, reply, qc, updates.isError]);

  const act = async (e: Entry) => {
    const last = replies[e.id];
    if (last && last.answer !== "failed") return;
    reply(e, "busy");
    try {
      let ok = false;
      if (e.crystal) {
        await remoteApi.sync(e.id, { action: "now" });
        const fresh = await list.refetch({ throwOnError: true });
        refreshTeam(qc);
        const remote = fresh.data?.crystals.find((c) => c.id === e.id)?.remote;
        ok = !!remote && !remote.busy && !rank(remote);
      } else if (e.order === 5) {
        const result = await checkCloud();
        qc.setQueryData(cloudAccess.queryKey, result);
        ok = result.state === "on";
      } else if (rolled) {
        return updateReply(e, await actions.retry.mutateAsync());
      } else if (desktop()) {
        ok = !!(await updateNow());
        await updates.refetch();
      } else if (s) {
        const result =
          s.latest && canInstall(s) ? await actions.install.mutateAsync() : await actions.check.mutateAsync();
        return updateReply(e, result);
      }
      reply(e, ok ? "done" : "failed");
    } catch (error) {
      const why = e.id === "update" && error instanceof ApiError ? problemText(error) : undefined;
      reply(e, "failed", why);
    }
  };
  // A failure belongs only to the same entry in this opening of the window.
  let kept = replies;
  for (const { entry, answer } of Object.values(replies)) {
    if (answer === "failed") {
      if (!open || !entries.some((e) => e.id === entry.id && e.order === entry.order)) {
        if (kept === replies) kept = { ...replies };
        delete kept[entry.id];
      }
      continue;
    }
    const index = entries.findIndex((e) => e.id === entry.id);
    if (index < 0) entries.push(entry);
    else entries[index] = entry;
  }
  if (kept !== replies) setReplies(kept);
  return { entries: entries.sort((a, b) => a.order - b.order), replies: kept, act };
}

function TroubleIcon({ name }: { name: IconName }) {
  return name === "warn" ? <Sign tone="warning" /> : <Icon name={name} />;
}

function Line({
  first,
  count,
  place,
  children,
}: {
  first: Entry;
  count: number;
  place: Place;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { label, variants, head, icon, tone, progress } = words(t, first, i18n.language, !!desktop());
  const also = count ? ` · ${t("statusbar.also", { count })}` : "";
  const text = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const fit = () => {
      const choices = [...el.children] as HTMLElement[];
      const next = choices.findIndex((c) => c.scrollWidth <= el.clientWidth);
      const index = next === -1 ? choices.length - 1 : next;
      choices.forEach((c, i) => {
        c.style.visibility = i === index ? "visible" : "hidden";
      });
      setCut(index > 0 || next === -1 || choices[0]?.textContent !== label);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [label]);
  return (
    <SmallWindow
      place={place}
      part="trouble"
      label={label + also}
      tip={cut ? label + also : undefined}
      tone={tone}
      name={head}
      item={
        <>
          {first.moving ? <Meter percent={progress} /> : <TroubleIcon name={icon} />}
          <span className="sbar__variants" ref={text} aria-hidden="true">
            {[...new Set(variants)].map((s) => (
              <span key={s}>{s}</span>
            ))}
          </span>
          {also && <span>{also}</span>}
          {place.phone && <Icon name="chev" />}
        </>
      }
    >
      {children}
    </SmallWindow>
  );
}

export function Trouble({ place, local }: { place: Place; local: boolean }) {
  const { t, i18n } = useTranslation();
  const { entries, replies, act } = useTrouble(local, place.open === "trouble");
  const present = entries.length > 0;
  const end = useRef<HTMLDivElement>(null);
  const leaving = useExitAnimation(end, present);
  const { first, count } = useHeld({ first: entries[0], count: entries.length - 1 }, present);
  const { open, phone, show } = place;
  useLayoutEffect(() => {
    if (present || open !== "trouble") return;
    show(null);
    toKeeper();
  }, [present, open, show]);
  if (!first || (!present && !leaving)) return null;
  const go = (entry: Entry) => {
    show(null);
    if (entry.point) entry.point.onPress();
    else settingsWindow.open(words(t, entry, i18n.language, !!desktop()).target);
  };
  const line = (
    <Line first={first} count={count} place={place}>
      {entries.map((e) => {
        const row = words(t, e, i18n.language, !!desktop());
        const answer = replies[e.id]?.answer;
        const reason = replies[e.id]?.reason;
        const done = answer === "done";
        const busy = answer === "busy" || answer === "watch";
        return (
          <section className="small-trouble" key={e.id}>
            <h3 data-tone={row.tone}>
              <TroubleIcon name={row.icon} />
              {row.head}
            </h3>
            {row.sentence && <p>{row.sentence}</p>}
            {e.moving && <Meter percent={row.progress} />}
            {answer === "failed" && (
              <p role="alert">
                {t("statusbar.again")}
                {reason && ` · ${reason}`}
              </p>
            )}
            {row.deed && (
              <div className="small__buttons" aria-busy={busy || undefined}>
                <Button
                  size="sm"
                  variant="outline"
                  aria-disabled={busy || done}
                  className="sbar__spin"
                  onPress={() => (e.point ? go(e) : void act(e))}
                >
                  {(busy || done) && <Icon name={done ? "check" : "refresh"} />}
                  {done ? t("statusbar.done") : row.deed}
                </Button>
              </div>
            )}
            {row.deed && (
              <span className="sr-only" role="status">
                {busy && t("statusbar.working")}
              </span>
            )}
          </section>
        );
      })}
      <hr />
      <Row name={t("statusbar.more")} go={() => go(first)} />
    </Line>
  );
  const item = (
    <div ref={end} className="sbar__end" data-exiting={leaving || undefined} inert={leaving || undefined}>
      {line}
    </div>
  );
  return phone ? <footer className="keeper-status sbar sbar--line">{item}</footer> : item;
}
