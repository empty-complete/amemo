// Фоновая работа Хранителя: GET/PUT /maintenance и POST /maintenance/run, /maintenance/stop службы
// (amemo/service/maintenance_http.py, схема MaintenanceStatus в контракте v1). Своей политики здесь нет: кто может
// менять и что значит каждое состояние, решает служба.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type MaintenanceStatus = components["schemas"]["MaintenanceStatus"];
export type MaintenanceExecutor = components["schemas"]["MaintenanceExecutor"];
export type MaintenanceRun = components["schemas"]["MaintenanceRun"];
/** Тело PUT: флаги и исполнители («client:exact-model» или null — по умолчанию). */
export type MaintenanceChange = {
  enabled?: boolean;
  paused?: boolean;
  allow_clarity?: boolean;
  independent_review?: boolean;
  keeper_writes?: boolean;
  /** «Каталист проверяет записи» (стадия проверки обхода). */
  catalyst_verifies?: boolean;
  verify_budget?: number;
  auto_merge?: boolean;
  tidies?: boolean;
  when?: MaintenanceStatus["when"];
  week_share?: MaintenanceStatus["week_share"];
  offers?: boolean;
  linker?: string | null;
  reviewer?: string | null;
};

export const MAINTENANCE_KEY = ["maintenance"] as const;

/** Пока проход идёт — спрашивать часто, иначе раз в минуту: итог прохода появляется без перезагрузки. */
export function pollEvery(s: MaintenanceStatus | undefined): number {
  return s?.state === "running" ? 3_000 : 60_000;
}

// Обход, запрошенный на этом устройстве: когда нажали «Запустить обход». Служба берёт его не сразу, а строка
// состояния должна показать работу тотчас — до первого ответа, что проход идёт.
const passSubs = new Set<() => void>();
let requested: number | null = null;
export const passRequest = {
  set(at: number | null) {
    requested = at;
    for (const f of passSubs) f();
  },
};
/** Время запроса обхода (мс) или null. */
export const usePassRequested = () =>
  useSyncExternalStore(
    (f) => {
      passSubs.add(f);
      return () => passSubs.delete(f);
    },
    () => requested,
    () => null,
  );

/** Состояние обслуживания. Ответ 4xx (старая служба без /maintenance — 404) не повторяется. fast — спрашивать раз
 * в 2 с (обход запрошен, но ещё не начался). */
export function useMaintenance(fast = false) {
  return useQuery({
    queryKey: MAINTENANCE_KEY,
    queryFn: async () => data(await api.GET("/maintenance")),
    refetchInterval: (query) => (fast ? 2_000 : pollEvery(query.state.data)),
    refetchOnWindowFocus: true,
    retry: (n, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && n < 2,
  });
}

/** What the background work waits for; without it, or with the button alone, nothing waits. */
export const heldOf = (s?: Pick<MaintenanceStatus, "enabled" | "when" | "held">) =>
  (s?.enabled && s.when !== "button" && s.held) || null;

/** Включить, выключить, приостановить, продолжить, сменить исполнителя, запустить проход — обычным входом. */
export function useMaintenanceActions() {
  const qc = useQueryClient();
  const put = (s: MaintenanceStatus) => qc.setQueryData(MAINTENANCE_KEY, s);
  const flag = async (paused: boolean) => {
    const status = data(await api.PUT("/maintenance", { body: { paused } }));
    put(status);
    return status;
  };
  return {
    change: useMutation({
      // each answer is the whole state: an older one must not come last
      scope: { id: "maintenance" },
      mutationFn: async (body: MaintenanceChange) => data(await api.PUT("/maintenance", { body })),
      onSuccess: put,
    }),
    pause: useMutation({
      mutationFn: async () => {
        // Сначала закрываем путь следующему обходу, затем просим идущий закончить текущую запись.
        await flag(true);
        passRequest.set(null);
        return data(await api.POST("/maintenance/stop"));
      },
      onSuccess: put,
      onError: () => qc.invalidateQueries({ queryKey: MAINTENANCE_KEY }),
      onSettled: () => qc.invalidateQueries({ queryKey: q.maintenanceProgress().queryKey }),
    }),
    run: useMutation({
      mutationFn: async () => {
        if (qc.getQueryData<MaintenanceStatus>(MAINTENANCE_KEY)?.paused) await flag(false);
        return data(await api.POST("/maintenance/run"));
      },
      onMutate: () => passRequest.set(Date.now()),
      onSuccess: put,
      // проход уже идёт (409 maintenance_running) — свежий статус покажет его
      onError: () => {
        passRequest.set(null);
        void qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
      },
      // ход обхода виден сразу, а не через 15 с опроса в покое
      onSettled: () => qc.invalidateQueries({ queryKey: q.maintenanceProgress().queryKey }),
    }),
  };
}

/** Код причины может нести уточнение после двоеточия, exit_N — код выхода клиента: подпись — по основе. */
export const reasonBase = (code: string) => {
  const base = code.split(":", 1)[0] ?? code;
  return /^exit_\d+$/.test(base) ? "exit" : base;
};
