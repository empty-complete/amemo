// Расход лимитов провайдеров (GET /chat/usage): что прочитала служба у клиентов, как часто спрашивать и как
// сказать это коротко («13% 3 ч 30 м») и словами (подсказка). Полоса и чтение в фоне выключаются в
// настройках на этом устройстве; место «Расходы» читает лимит и тогда.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState, useSyncExternalStore } from "react";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { components } from "../../api/schema";
import { useConnections } from "../chat/api";
import "./i18n/load";

export type ProviderUsage = components["schemas"]["ProviderUsage"];
export type UsageWindow = ProviderUsage["windows"][number];

export const LIMIT_WARNING = 90;
const EVERY = 5 * 60_000;
const SOON = 3_000;
const KEY = "amemo.usage.polling";
const subs = new Set<() => void>();
const read = () => {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
};
let on = read();

/** «Показывать лимит внизу»: полоса и чтение в фоне (по умолчанию — да). */
export const usagePolling = {
  get: () => on,
  set(next: boolean) {
    on = next;
    try {
      if (next) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, "off");
    } catch {
      // без хранилища выбор живёт, пока открыто окно
    }
    for (const f of subs) f();
  },
};
export const useUsagePolling = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => on,
    () => true,
  );

const reading = (rows?: ProviderUsage[]) => !!rows?.some((p) => p.state === "reading");
/** Раз в 5 минут; пока клиент ещё отвечает службе (reading) — раз в 3 секунды. Без фона — только второе. */
export const pollEvery = (rows?: ProviderUsage[], background = true) =>
  reading(rows) ? SOON : background && EVERY;

/** Расход по провайдерам: по pollEvery, пока чтение включено и вошёл владелец; ошибка — тихо, без повторов.
 * always — место, которое читает его, когда открыто, и при выключенной полосе. */
export function useUsage(always = false) {
  const background = useUsagePolling();
  const enabled = background || always;
  const { owner, scope, session, query: agents } = useConnections();
  const qc = useQueryClient();
  const [refreshError, setRefreshError] = useState<number>();
  const key = ["provider-usage", ...scope];
  const query = useQuery({
    queryKey: key,
    // once: the passes of Catalyst do not follow a question of the page alone
    queryFn: async () =>
      data(await api.GET("/chat/usage", { params: { query: background ? {} : { once: true } } })),
    enabled: enabled && owner,
    refetchInterval: (query) => pollEvery(query.state.data?.providers, background),
    staleTime: EVERY,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const refresh = async () => {
    try {
      const fresh = data(await api.GET("/chat/usage", { params: { query: { refresh: true } } }));
      qc.setQueryData(key, fresh);
      setRefreshError(undefined);
    } catch {
      setRefreshError(query.dataUpdatedAt);
    }
  };
  const stale =
    session.isError ||
    session.fetchStatus === "paused" ||
    agents.fetchStatus === "paused" ||
    (agents.error instanceof ApiError && agents.error.status === 0) ||
    query.isError ||
    query.fetchStatus === "paused" ||
    refreshError === query.dataUpdatedAt;
  const slots = (enabled && owner ? (query.data?.providers ?? []) : [])
    .filter((p) => p.state !== "unsupported" && (p.windows.length || (!stale && p.state === "reading")))
    .map((p) => (stale ? { ...p, state: "unavailable" as const } : p));
  const shown = slots.filter((p) => p.windows.length > 0);
  return { query, slots, shown, refresh, enabled, reading: reading(slots) };
}

/** Время до сброса коротко: «4 д 13 ч», «3 ч 30 м», «12 м»; прошло или неизвестно — пусто. */
export function untilReset(t: TFunction, at: string | null | undefined, now = Date.now()): string {
  if (!at) return "";
  const minutes = Math.ceil((Date.parse(at) - now) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d > 0)
    return h > 0 ? `${t("statusbar.d", { n: d })} ${t("statusbar.h", { n: h })}` : t("statusbar.d", { n: d });
  if (h > 0)
    return m > 0 ? `${t("statusbar.h", { n: h })} ${t("statusbar.m", { n: m })}` : t("statusbar.h", { n: h });
  return t("statusbar.m", { n: m });
}

export function windowName(t: TFunction, w: UsageWindow) {
  if (w.kind === "other" && w.minutes && w.minutes >= 28 * 1440) return t("statusbar.month");
  if (w.kind === "model" && !w.scope) return t("statusbar.window_week");
  return t(`statusbar.window_${w.kind}`, { model: w.scope ?? "" });
}

export const percent = (n: number) => `${n}\u00a0%`;
export const timeOf = (at: string) =>
  new Date(at).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });

export function lastRead(t: TFunction, p: ProviderUsage) {
  return p.read_at ? t("statusbar.read_at", { time: timeOf(p.read_at) }) : t("statusbar.no_answer");
}

/** Окно словами: «Неделя: использовано 34 %, сброс через 6 д». */
export function windowWords(t: TFunction, w: UsageWindow, now = Date.now()): string {
  const name = windowName(t, w);
  const left = untilReset(t, w.resets_at, now);
  return left
    ? t("statusbar.window_reset", { name, percent: w.percent, time: left })
    : t("statusbar.window", { name, percent: w.percent });
}

/** Окно для полосы: самое израсходованное. */
export const fullest = (p: ProviderUsage): UsageWindow =>
  p.windows.reduce<UsageWindow>(
    (a, b) => (b.percent > a.percent ? b : a),
    p.windows[0] ?? { kind: "other", percent: 0, resets_at: null, minutes: null, scope: null },
  );
