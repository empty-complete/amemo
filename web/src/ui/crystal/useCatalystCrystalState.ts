// Состояние кристалла из данных приложения (план, §2) — единственное место, где оно решается. Входы: подключения и
// стадия хранителя («answering» — модель пишет ответ), запросы Каталисту (ключ мутации `keeper-work`, в том числе
// новые запросы команды), задания Каталиста (`GET /catalyst/jobs`: идущие — «думает», ждущие решения — «нужен
// человек»), сигналы диктовки с громкостью и предложений, ждущих подтверждения. Порядок важности — в `crystalState`.
// Само время тоже вход: «готово» гаснет через 1,2 с, долгий покой переходит в сон.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { keeperOf, useConnections } from "../../features/chat/api";
import { crystalSignals, useCrystalSignals } from "./signals";
import { type CrystalInput, type CrystalState, crystalState, nextChangeIn } from "./state";

const BUSY = new Set(["working", "searching", "organizing", "statistics", "reviewing", "answering"]);
const FAULT = new Set(["error", "background_error"]);

/** Входы из ответа о подключениях — отдельно от хука, чтобы проверять без сети. */
export function inputFromActivity(a: {
  keeper: boolean;
  activity?: string | null;
  offline?: boolean;
  failed?: boolean;
  sending?: boolean;
  /** Задания Каталиста этого человека в очереди или в работе. */
  jobs?: number;
  /** Задания, которые ждут решения человека. */
  waiting?: number;
}): Pick<CrystalInput, "connected" | "error" | "running" | "streaming" | "attention"> {
  const activity = a.activity ?? (a.keeper ? "idle" : "disconnected");
  return {
    connected: a.keeper && activity !== "disconnected",
    error: !!a.offline || !!a.failed || FAULT.has(activity),
    running: !!a.sending || BUSY.has(activity) || (a.jobs ?? 0) > 0,
    streaming: activity === "answering",
    attention: (a.waiting ?? 0) > 0,
  };
}

export function useCatalystCrystalState(): { state: CrystalState; level: number } {
  const { query, session, scope, owner } = useConnections();
  const signals = useCrystalSignals();
  const client = useQueryClient();
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  const error = query.error ?? session.error;
  const [sending, setSending] = useState(false);

  const jobsKey = ["crystal-jobs", ...scope];
  // задания Каталиста (команда, обход по запросу): идут — «думает» и без открытого чата, ждут решения — «нужен человек»
  const jobs = useQuery({
    queryKey: jobsKey,
    queryFn: async () => data(await api.GET("/catalyst/jobs")),
    enabled: owner && !!keeperOf(query.data),
    retry: false,
    refetchInterval: (q) => ((q.state.data?.active ?? 0) > 0 ? 2_000 : 10_000),
  });
  const active = jobs.data?.active ?? 0;
  const waiting = jobs.data?.jobs.length ?? 0;
  // задание закончилось — одна вспышка «готово»
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current > 0 && active === 0 && waiting === 0) crystalSignals.done();
    wasActive.current = active;
  }, [active, waiting]);

  // запрос Каталисту: идёт — «думает», закончился удачно — одна вспышка «готово»; запрос в новый диалог только
  // ставит задание, поэтому после него не вспышка, а свежий список заданий
  const jobsRef = useRef(jobsKey);
  jobsRef.current = jobsKey;
  useEffect(() => {
    const cache = client.getMutationCache();
    const mine = (key: unknown) => Array.isArray(key) && key[0] === "keeper-work";
    const sync = () =>
      setSending(cache.getAll().some((m) => mine(m.options.mutationKey) && m.state.status === "pending"));
    sync();
    return cache.subscribe((e) => {
      const key = e.mutation?.options.mutationKey;
      if (!mine(key)) return;
      sync();
      if (e.type !== "updated" || e.action.type !== "success") return;
      if ((key as unknown[])[1] === "dialogue") void client.invalidateQueries({ queryKey: jobsRef.current });
      else crystalSignals.done();
    });
  }, [client]);

  const fromApp = inputFromActivity({
    keeper: !!keeperOf(query.data),
    activity: query.data?.activity?.state,
    offline: paused || (error instanceof ApiError && error.status === 0),
    failed: !!error,
    sending,
    jobs: active,
    waiting,
  });
  const input: CrystalInput = {
    ...fromApp,
    streaming: fromApp.streaming || signals.streaming,
    attention: fromApp.attention || signals.attention,
    dictating: signals.dictating,
    doneAt: signals.doneAt,
  };

  // последнее событие: любое изменение работы, потока, диктовки или вспышки
  const marker = `${input.running}|${input.streaming}|${input.dictating}|${input.attention}|${input.doneAt}`;
  const last = useRef({ marker, at: Date.now() });
  if (last.current.marker !== marker) last.current = { marker, at: Date.now() };
  input.lastActivityAt = last.current.at;

  const [now, setNow] = useState(() => Date.now());
  const state = crystalState(input, Math.max(now, last.current.at));
  const wait = nextChangeIn(input, Date.now());
  useEffect(() => {
    if (wait == null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), wait + 20);
    return () => clearTimeout(timer);
  }, [wait]);
  return { state, level: signals.level };
}
