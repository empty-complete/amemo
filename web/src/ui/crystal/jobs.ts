// Задания Каталиста для кристалла: один запрос GET /catalyst/jobs на всё приложение. Живых кристаллов несколько
// (строка состояния, шапка панели, большой в пустом чате) — опрашивает только первый смонтированный, остальные
// читают тот же кэш. Решение по заданию сбрасывает ключ `CRYSTAL_JOBS`, чтобы кристалл не ждал следующего опроса.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, data } from "../../api/client";

export const CRYSTAL_JOBS = "crystal-jobs";
const BUSY_MS = 2_000;
const IDLE_MS = 10_000;

const members: object[] = [];
const subs = new Set<() => void>();
const notify = () => {
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** Этот экземпляр — ведущий: опрашивает и решает о вспышке «готово» за всех. */
function useLeader() {
  const [me] = useState(() => ({}));
  useEffect(() => {
    members.push(me);
    notify();
    return () => {
      members.splice(members.indexOf(me), 1);
      notify();
    };
  }, [me]);
  return useSyncExternalStore(
    subscribe,
    () => members[0] === me,
    () => false,
  );
}

export function useCrystalJobs(scope: unknown[], owner: boolean) {
  const leader = useLeader();
  const query = useQuery({
    queryKey: [CRYSTAL_JOBS, ...scope],
    queryFn: async () => data(await api.GET("/catalyst/jobs")),
    enabled: owner,
    retry: false,
    // кристаллы монтируются вместе: один запрос на всех
    staleTime: 1_000,
    refetchInterval: leader ? (q) => ((q.state.data?.active ?? 0) > 0 ? BUSY_MS : IDLE_MS) : false,
  });
  // выключенный запрос хранит прошлый ответ: его задания могли уже кончиться
  const value = owner ? query.data : undefined;
  return {
    leader,
    read: query.dataUpdatedAt,
    held: value?.jobs.map((job) => job.id) ?? [],
    active: value?.active ?? 0,
    // the list also holds jobs that wait by themselves (subscription, retry, runs of the day): only a question asks
    waiting: value?.jobs.filter((job) => job.state === "waiting_user").length ?? 0,
    /** Идущие задания по id: ушедшее из списка читается по id, чтобы знать, чем оно кончилось. */
    running: value?.running ?? [],
  };
}
