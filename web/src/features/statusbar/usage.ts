// Расход лимитов провайдеров (GET /chat/usage): что прочитала служба у клиентов, как часто спрашивать и как
// сказать это коротко («13% 3 ч 30 м») и словами (подсказка). Чтение выключается в настройках на этом
// устройстве.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useSyncExternalStore } from "react";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { useConnections } from "../chat/api";
import "./i18n/load";

export type ProviderUsage = components["schemas"]["ProviderUsage"];
export type UsageWindow = ProviderUsage["windows"][number];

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

/** Чтение расхода включено (по умолчанию — да). */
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
/** Раз в 5 минут; пока клиент ещё отвечает службе (reading) — раз в 3 секунды. */
export const pollEvery = (rows?: ProviderUsage[]) => (reading(rows) ? SOON : EVERY);

/** Расход по провайдерам: по pollEvery, пока чтение включено и вошёл владелец; ошибка — тихо, без повторов. */
export function useUsage() {
  const enabled = useUsagePolling();
  const { owner, scope } = useConnections();
  const qc = useQueryClient();
  const key = ["provider-usage", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/chat/usage")),
    enabled: enabled && owner,
    refetchInterval: (query) => pollEvery(query.state.data?.providers),
    staleTime: EVERY,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const refresh = async () => {
    const fresh = data(await api.GET("/chat/usage", { params: { query: { refresh: true } } }));
    qc.setQueryData(key, fresh);
  };
  const shown = enabled && owner ? (query.data?.providers ?? []).filter((p) => p.windows.length > 0) : [];
  return { query, shown, refresh, enabled, reading: reading(query.data?.providers) };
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

/** Окно коротко: «13% 3 ч 30 м»; окно модели — «36% Fable». */
export function windowShort(t: TFunction, w: UsageWindow, now = Date.now()): string {
  if (w.kind === "model") return `${w.percent}%${w.scope ? ` ${w.scope}` : ""}`;
  const left = untilReset(t, w.resets_at, now);
  return left ? `${w.percent}% ${left}` : `${w.percent}%`;
}

/** Окно словами: «Неделя: использовано 34 %, сброс через 6 д». */
export function windowWords(t: TFunction, w: UsageWindow, now = Date.now()): string {
  const name = t(`statusbar.window_${w.kind}`, { model: w.scope ?? "" });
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

/** Провайдер amemo для значка: по id провайдера службы. */
export const markOf = (p: Pick<ProviderUsage, "provider">) => p.provider;
