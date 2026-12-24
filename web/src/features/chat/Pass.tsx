// Поиск связей (обход) в панели Каталиста: кнопка запуска и строка состояния. Запрошенный проход виден сразу и до
// конца: что Каталист делает словами и сколько сделано, затем одна строка итога со ссылкой на проверку; ошибка —
// что случилось и что делать. Источник — GET /maintenance (state, runs, last_run, pending). Когда служба отдаёт
// progress {done, total} (ветка feat/catalyst-crystal), строка показывает «34 из 120»; до того — сколько идёт.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import {
  type MaintenanceStatus,
  reasonBase,
  useMaintenance,
  useMaintenanceActions,
} from "../maintenance/api";
import { settingsWindow } from "../settings/store";

// время запроса прохода из этой панели: итог показывается для прохода, начатого после него (переживает смену чата)
let requested: number | null = null;
const listeners = new Set<() => void>();
const store = {
  get: () => requested,
  set: (at: number | null) => {
    requested = at;
    for (const l of listeners) l();
  },
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

type Progress = { done: number; total: number };

function progressOf(s: MaintenanceStatus | undefined): Progress | null {
  const p = (s as { progress?: Partial<Progress> | null } | undefined)
    ?.progress;
  return p &&
    typeof p.done === "number" &&
    typeof p.total === "number" &&
    p.total > 0
    ? { done: p.done, total: p.total }
    : null;
}

function minutesSince(at: string | null | undefined, now: number) {
  return at ? Math.max(0, Math.floor((now - Date.parse(at)) / 60_000)) : 0;
}

/** Кнопка «Найти и проверить связи»: пока проход идёт — нажать нельзя, подпись говорит, что он идёт. */
export function PassButton({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const status = useMaintenance();
  const { run } = useMaintenanceActions();
  const running = status.data?.state === "running" || run.isPending;
  return (
    <p className="chat-pass">
      <button
        type="button"
        className="chat-textbtn"
        aria-busy={running || undefined}
        disabled={disabled || running}
        onClick={() => {
          store.set(Date.now());
          run.mutate(undefined, {
            onSettled: () =>
              qc.invalidateQueries({ queryKey: ["chat-agents"] }),
          });
        }}
      >
        {running ? t("chat.pass.button_running") : t("chat.runPass")}
      </button>
      {!running && <span className="chat-note">{t("chat.passHelp")}</span>}
    </p>
  );
}

/** Строка прохода над полем вопроса: идёт — что и сколько; кончился запрошенный — итог; ошибка — что делать. */
export function PassStatus() {
  const { t } = useTranslation();
  const status = useMaintenance();
  const { run } = useMaintenanceActions();
  const asked = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [now, setNow] = useState(() => Date.now());
  const s = status.data;
  const running = s?.state === "running";
  // ход прохода — общий запрос с кристаллом Каталиста (GET /maintenance/progress): «34 из 120»
  const pass = useQuery({
    ...q.maintenanceProgress(),
    enabled: running || !!asked,
  }).data;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [running]);
  // запрошенный проход ещё без итога: служба может начать его не сразу, а кончить быстро — спрашивать часто,
  // пока не придёт итог этого прохода (иначе опрос раз в минуту)
  const doneAt = s?.last_run?.finished_at
    ? Date.parse(s.last_run.finished_at)
    : 0;
  const waiting = !!asked && !running && doneAt < asked - 5_000 && !run.isError;
  const { refetch } = status;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => void refetch(), 3_000);
    return () => clearInterval(id);
  }, [waiting, refetch]);
  const elapsed = (minutes: number) =>
    minutes < 60
      ? t("chat.pass.minutes", { count: minutes })
      : t("chat.pass.hours", { count: Math.floor(minutes / 60) });
  if (run.isError && asked) {
    const busy =
      run.error instanceof ApiError && run.error.code === "maintenance_running";
    if (!busy)
      return (
        <div className="chat-passline chat-passline--error" role="alert">
          <span>
            {t("chat.pass.failed", {
              reason: errorText(run.error, t("chat.offline")),
            })}
          </span>
          <button
            type="button"
            className="chat-textbtn"
            onClick={() => settingsWindow.open("keeper")}
          >
            {t("keeper.settings_link")}
          </button>
        </div>
      );
  }
  if (running || run.isPending || waiting) {
    const stage = s?.runs.find((r) => r.state === "running");
    const what = t(
      stage?.role === "reviewer"
        ? "chat.pass.reviewing"
        : stage?.role === "verifier"
          ? "chat.pass.verifying"
          : "chat.pass.linking",
    );
    const progress =
      pass?.running && pass.phase !== "reviewing" && pass.total
        ? { done: pass.seen, total: pass.total }
        : progressOf(s);
    const how = progress
      ? t("chat.pass.progress", { done: progress.done, total: progress.total })
      : elapsed(
          minutesSince(
            stage?.started_at ??
              (asked ? new Date(asked).toISOString() : s?.last_run?.started_at),
            now,
          ),
        );
    return (
      <div className="chat-passline" role="status">
        <span className="chat-passline__what">{what}</span>
        <span className="chat-note">{how}</span>
      </div>
    );
  }
  const last = s?.last_run;
  const finished = last?.finished_at ? Date.parse(last.finished_at) : 0;
  if (!asked || !last || finished < asked - 5_000) return null;
  if (last.result === "done") {
    const waiting = Object.values(s?.pending ?? {}).reduce((a, b) => a + b, 0);
    return (
      <div className="chat-passline" role="status">
        <span>
          {waiting
            ? t("chat.pass.done", { count: waiting })
            : t("chat.pass.done_none")}
        </span>
        {waiting > 0 && (
          <Link className="chat-textbtn" to="/review">
            {t("chat.pass.review")}
          </Link>
        )}
        <button
          type="button"
          className="chat-textbtn chat-passline__close"
          onClick={() => store.set(null)}
        >
          {t("chat.pass.hide")}
        </button>
      </div>
    );
  }
  const reason = last.reasons[0];
  return (
    <div className="chat-passline chat-passline--error" role="alert">
      <span>
        {t("chat.pass.failed", {
          reason: reason
            ? t(`maintenance.reason.${reasonBase(reason)}`, {
                defaultValue: t(`maintenance.result.${last.result}`),
              })
            : t(`maintenance.result.${last.result}`),
        })}
      </span>
      <button
        type="button"
        className="chat-textbtn"
        onClick={() => settingsWindow.open("keeper")}
      >
        {t("keeper.settings_link")}
      </button>
    </div>
  );
}
