import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import type { Dot } from "../../ui/crystal/look";
import { crystalSignals } from "../../ui/crystal/signals";
import type { CrystalState } from "../../ui/crystal/state";
import { useCatalystCrystalState } from "../../ui/crystal/useCatalystCrystalState";
import { dayText, modelTitle } from "../../ui/format";
import { providerOfAgent } from "../../ui/ProviderMark";
import { clientName, profileOf } from "../chat/api";
import { askPanel, ownerKey, retryQuestion, seenJob, useResult } from "../chat/results";
import { providerOf, useAccounts, useModels, useNotices, useRefresh } from "../keeper/api";
import { type Power, useKeeper } from "../keeper/power";
import {
  heldOf,
  passRequest,
  reasonBase,
  useMaintenance,
  useMaintenanceActions,
  usePassRequested,
} from "../maintenance/api";
import { settingsWindow } from "../settings/store";
import { fullest, LIMIT_WARNING, percent, timeOf } from "./limits";
import { type Place, Row, SmallWindow, toKeeper } from "./SmallWindow";
import { type Limits, Usage, UsageDetails } from "./Usage";

// the words of his message come with it
const NoticeLine = lazy(() => import("../keeper/Notice").then((m) => ({ default: m.NoticeLine })));

function usePass() {
  const { t } = useTranslation();
  const requested = usePassRequested();
  const [now, setNow] = useState(Date.now);
  const waiting = requested != null && now - requested < 120_000;
  const m = useMaintenance(waiting).data;
  const running = m?.state === "running";
  const progress = useQuery({ ...q.maintenanceProgress(), enabled: running }).data;
  const last = m?.last_run?.started_at ? Date.parse(m.last_run.started_at) : null;
  const settled = requested != null && (running || (last != null && last >= requested - 5_000));
  useEffect(() => {
    if (settled) passRequest.set(null);
  }, [settled]);
  useEffect(() => {
    if (requested == null) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
      // it never began: nobody says any longer that it is about to
      if (Date.now() - requested >= 120_000) passRequest.set(null);
    }, 5_000);
    return () => window.clearInterval(id);
  }, [requested]);
  const role = m?.runs.find((r) => r.state === "running")?.role;
  let line = waiting && !settled ? t("statusbar.pass_requested") : "";
  if (running) {
    line = t(role ? `statusbar.pass_${role}` : "statusbar.pass_running");
    if (progress?.running && progress.phase !== "reviewing" && progress.total) {
      const { total, seen } = progress;
      line += `, ${t("statusbar.progress", { total, seen })}`;
    }
  }
  return { m, running, line };
}

/** The date on this computer: his work is counted by it, whatever zone the moment is written in. */
const dayOf = (at: string) => {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

type LastRun = { started_at: string | null; finished_at: string | null };

function useLastPass(person: string, open: boolean, run: LastRun | null) {
  const { t, i18n } = useTranslation();
  const last = run?.finished_at;
  const done = useQuery({
    queryKey: ["statusbar-done", person, last],
    enabled: open,
    retry: false,
    queryFn: async () => data(await api.GET("/catalyst/done")),
  });
  if (!done.isSuccess || done.isFetching) return "";
  const { days } = done.data;
  // a pass may begin before midnight and end after it
  const near = last ? [dayOf(run?.started_at ?? last), dayOf(last)] : null;
  const day = near ? days.find((d) => near.includes(d.day)) : days[0];
  // The service sorts groups by size. On a busy day it returns counts alone.
  const group = day?.groups.reduce((latest, next) => {
    const a = latest?.rows?.[0]?.at;
    const b = next.rows?.[0]?.at;
    return b && (!a || Date.parse(b) > Date.parse(a)) ? next : latest;
  }, day.groups[0]);
  const event = group?.rows?.[0]?.at;
  const at = event ?? last ?? (day && `${day.day}T12:00:00`);
  if (!at || (!group && !last)) return "";
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  const when = today ? t("statusbar.today") : dayText(date, i18n.language);
  const time = event || last ? `, ${timeOf(at)}` : "";
  const what = group ? t(`statusbar.last_${group.group}`, { count: group.n }) : t("statusbar.finished");
  return `${when}${time} · ${what}`;
}

function keeperProblem(input: {
  offline: boolean;
  failed: boolean;
  state?: string;
  pass: boolean;
  auth: boolean;
  checked: boolean;
  signingIn: boolean;
  account?: string;
  disconnected: boolean;
  power: Power["state"];
}) {
  if (input.offline) return "offline";
  if (input.failed) return "failed";
  if (input.power === "reading") return null;
  if (input.power === "off" && !input.pass) return "off";
  if (input.state === "background_error" && input.pass) return null;
  if (input.auth) {
    if (input.signingIn) return "signin";
    const signedIn = input.account === "signed_in" || input.account === "api_key";
    return input.checked && signedIn ? "failed" : "signin";
  }
  if (input.power === "none") return "disconnected";
  if (input.state === "error" || input.state === "background_error") return "failed";
  return input.disconnected ? "disconnected" : null;
}

export function Keeper({
  place,
  limits,
  width,
  onChat,
}: {
  place: Place;
  limits: Limits;
  width: number;
  onChat: () => void;
}) {
  const { t } = useTranslation();
  const open = place.open === "keeper";
  const { connections, keeper, listed: accounts, power } = useKeeper(open);
  const { query, session, owner, busy: asking } = connections;
  const person = ownerKey(session.data?.base, session.data?.agent);
  const result = useResult(person);
  const agent = keeper ?? query.data?.agents.find((a) => a.slot === "linker");
  const pass = usePass();
  const activity = query.data?.activity;
  // The own model answers in the panel only; a refusal of a pass belongs to the agent that does the pass.
  const passes = ["background_error", "organizing", "reviewing", "reading"].includes(activity?.state ?? "");
  const client = (passes && pass.m?.executors.linker.client) || agent?.client || "";
  const providers = accounts.data?.providers;
  const provider = providerOf(providers, client);
  const id = provider?.id ?? providerOfAgent(`model:${client}`) ?? client;
  const name = provider?.name ?? clientName(client);
  const models = useModels(open ? providerOf(providers, keeper?.client ?? "") : undefined);
  const listed = models.data?.models.find((row) => row.id === keeper?.model);
  const model = listed?.label ?? modelTitle(keeper?.model);
  const actions = useMaintenanceActions();
  const { login } = useAccounts();
  const { providers: refreshProviders } = useRefresh();
  const paused = pass.m?.paused ?? query.data?.paused;
  const running = pass.running && !paused;
  const crystal = useCatalystCrystalState({ attention: false });
  const error = query.error ?? session.error;
  const offline =
    session.fetchStatus === "paused" ||
    query.fetchStatus === "paused" ||
    (error instanceof ApiError && error.status === 0);
  const reason = reasonBase(activity?.reason || agent?.reason || "");
  const disconnected = activity?.state === "offline" || activity?.state === "disconnected";
  const auth = reason === "auth_required";
  const account = provider?.account.state;
  const refusal = auth ? JSON.stringify([person, client, activity?.state, activity?.thread]) : null;
  // A stored login can be revoked. Only a new sign-in can clear this refusal.
  const [checked, setChecked] = useState<string | null>(null);
  const [finish, setFinish] = useState<{ opened: boolean; command: string }>();
  useEffect(() => {
    if (!refusal || asking || running) setChecked(null);
    else if (account === "signed_out") setChecked(refusal);
  }, [refusal, account, asking, running]);
  const problem = keeperProblem({
    offline: offline || session.isError,
    failed: query.isError,
    state: activity?.state,
    pass: running || !!pass.line,
    auth,
    checked: checked === refusal,
    signingIn: !!finish,
    account,
    disconnected,
    power: power.state,
  });
  const current = limits.shown.find((p) => p.provider === id && p.state !== "unavailable");
  const top = current && fullest(current);
  const waiting = heldOf(pass.m);
  const held = waiting?.reason === "week_full" ? waiting : null;
  const high = !!held || !!(top && top.percent >= LIMIT_WARNING);
  const reset = held?.until ?? top?.resets_at;
  const back = reset && t(`statusbar.day_${new Date(reset).getDay()}`);
  const near = back ? t("statusbar.back", { day: back }) : t("statusbar.near");
  const busy = ["thinking", "answering", "listening"].includes(crystal.state);
  const working = running || (busy && (!paused || crystal.state !== "thinking"));
  const run = pass.m?.last_run;
  const notice = useNotices().query.data?.open;
  const finished = run?.result === "done" || run?.result === "partial" ? run : null;
  const last = useLastPass(person, open && owner && !working && !problem, finished);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const command = problem === "signin" && finish && !finish.opened ? finish.command : null;
  useEffect(() => {
    if (!open || problem !== "signin") setFinish(undefined);
    if (!open) setFailed(false);
    if (open && !problem && result) seenJob(result.id);
  }, [open, problem, result]);
  useEffect(() => {
    if (!open || problem !== "signin") return;
    const check = () => {
      void refreshProviders()
        .then(() => {
          if (!finish) return;
          setChecked(refusal);
          setFinish((current) => (current === finish ? undefined : current));
        })
        .catch(() => undefined);
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [open, problem, refreshProviders, finish, refusal]);
  const line = () => {
    if (problem === "signin") {
      if (command) return `${t("keeper.login_command")} ${command}`;
      return finish?.opened ? t("statusbar.finish_signin") : t("statusbar.disconnected");
    }
    if (problem === "failed") {
      if (!reason || auth) return t("statusbar.failed");
      if (reason.includes("timeout")) return t("statusbar.timeout", { name });
      return t(`maintenance.reason.${reason}`, { defaultValue: t("statusbar.failed") });
    }
    if (problem === "off") return t("keeper.idle");
    if (problem) return t(`statusbar.${problem}`);
    if (result) return t("statusbar.ready", { title: result.title });
    if (crystal.state === "listening" || crystal.state === "answering")
      return t(`statusbar.${crystal.state}`);
    if (paused) return t("statusbar.paused");
    if (activity?.state === "reading") return t("statusbar.reading");
    if (pass.line) return pass.line;
    if (busy) return t("statusbar.thinking");
    if (high) return near;
    return notice ? t("statusbar.message") : last;
  };
  const trouble = problem === "failed" || problem === "signin";
  const state = (): CrystalState => {
    if (problem) return trouble ? "error" : "sleeping";
    // the moment a work is done, then a message that waits
    if (result) return crystal.state === "done" ? "done" : "attention";
    if (query.isPending) return "idle";
    if (crystal.state === "listening" || crystal.state === "answering") return crystal.state;
    if (paused) return "sleeping";
    if (running) return "thinking";
    return crystal.state;
  };
  const go = (to: string) => {
    place.show(null);
    settingsWindow.open(to);
  };
  const panel = () => {
    place.show(null);
    askPanel(person, result?.thread);
    onChat();
  };
  const act = async () => {
    if (pending) return;
    if (problem === "disconnected") return go("keeper");
    setPending(true);
    setFailed(false);
    try {
      if (problem === "off") await power.turnOn();
      else if (problem === "signin") {
        setFinish(await login.mutateAsync(id));
        await refreshProviders();
      } else if (error || offline) {
        if (session.isError || !session.data) await session.refetch({ throwOnError: true });
        else await query.refetch({ throwOnError: true });
      } else if (activity?.state === "error" && keeper) {
        setChecked(null);
        const repeat = retryQuestion(person, profileOf(keeper));
        if (!repeat || (await repeat()) === false) {
          place.show(null);
          askPanel(person, activity.thread);
          onChat();
        }
      } else if (running) await actions.pause.mutateAsync();
      else {
        setChecked(null);
        await actions.run.mutateAsync();
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  const signedOut = problem === "signin" || problem === "disconnected";
  const showLimits = owner && !signedOut && power.state === "on";
  const available = showLimits && limits.shown.length > 0;
  const { open: part, show } = place;
  useLayoutEffect(() => {
    if (part !== "usage" || available) return;
    show(null);
    toKeeper();
  }, [part, show, available]);
  const text = line();
  const title = t("statusbar.catalyst");
  const hint = problem || working || result || paused || high || pass.line || notice ? text : "";
  // the message itself waits in the panel, so the window leads there and nowhere else: only his work can be stopped,
  // and what the person has stopped can be started
  const waits = !problem && !working && !paused && !!(result || notice || held);
  const label = problem === "off" ? text : hint ? t("statusbar.catalyst_tip", { state: hint }) : title;
  const usage = place.phone && available && part === "usage";
  const deed = signedOut ? "sign_in" : "retry";
  const muted = problem === "disconnected" || problem === "off";
  const reading = !problem && power.state === "reading";
  // blue — a thing is ready or he has something to say, yellow — he needs the person, something failed or a limit is
  // near, a ring — seen and not opened, not answered
  const dot = ((): Dot | null => {
    if (problem) return trouble ? "needs" : null;
    if (result && !result.seen) return "new";
    if (high) return "needs";
    if (notice && !notice.seen) return "new";
    return result || notice ? "seen" : null;
  })();
  // everywhere he stands the circle is the same
  useEffect(() => {
    crystalSignals.set({ dot });
    return () => crystalSignals.set({ dot: null });
  }, [dot]);
  return (
    <>
      <SmallWindow
        place={place}
        part="keeper"
        name={usage ? t("statusbar.limits") : title}
        label={label}
        tip={label}
        tone={problem ? (muted ? "muted" : "warn") : undefined}
        item={
          <>
            <span className="sbar__figure" data-problem={problem ?? undefined}>
              <CatalystCrystal state={state()} level={crystal.level} size={24} dot={dot} decorative />
            </span>
            {signedOut && !place.phone && <span className="sbar__state">{t("statusbar.disconnected")}</span>}
          </>
        }
      >
        {usage ? (
          <UsageDetails limits={limits} close={() => place.show(null)} />
        ) : (
          <>
            <div className="small__cat">
              <h3>{title}</h3>
              {command ? (
                <p>
                  {t("keeper.login_command")} <code>{command}</code>
                </p>
              ) : (
                text && (
                  <p>
                    {notice && text === t("statusbar.message") ? (
                      <Suspense fallback={text}>
                        <NoticeLine notice={notice} />
                      </Suspense>
                    ) : (
                      text
                    )}
                  </p>
                )
              )}
              {failed && <p role="alert">{t("statusbar.again")}</p>}
              <div className="small__buttons">
                {!problem && !reading && (
                  <Button size="sm" variant="primary" onPress={panel}>
                    {t(result || waits ? "statusbar.open" : "statusbar.ask")}
                  </Button>
                )}
                {!waits && !reading && (
                  <Button
                    size="sm"
                    variant="outline"
                    isPending={pending}
                    isDisabled={!problem && !running && (busy || high || pass.running || !!pass.line)}
                    onPress={act}
                  >
                    {problem === "off"
                      ? t("keeper.turn_on")
                      : t(`statusbar.${problem ? deed : running ? "pause" : "run"}`)}
                  </Button>
                )}
              </div>
            </div>
            <hr />
            {keeper && model && <Row name={t("statusbar.model")} value={model} go={() => go("keeper")} />}
            {place.phone && available && (
              <Row
                name={t("statusbar.limits")}
                value={limits.shown.map((p) => percent(fullest(p).percent)).join(" · ")}
                go={() => place.show("usage")}
              />
            )}
            <Row name={t("statusbar.more")} go={() => go("keeper/background")} />
          </>
        )}
      </SmallWindow>
      {!place.phone && showLimits && <Usage limits={limits} place={place} width={width} />}
      <span role="status" className="sr-only">
        {hint}
      </span>
    </>
  );
}
