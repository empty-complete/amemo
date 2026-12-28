// Состояние кристалла из данных приложения (план, §2) — единственное место, где оно решается. Входы: подключения и
// стадия хранителя («answering» — модель пишет ответ), запросы Каталисту (ключ мутации `keeper-work`, в том числе
// новые запросы команды), задания Каталиста (`GET /catalyst/jobs`: идущие — «думает», ждущие решения — «нужен
// человек»), сигналы диктовки с громкостью и предложений, ждущих подтверждения. Порядок важности — в `crystalState`.
// Само время тоже вход: «готово» гаснет через 1,2 с, долгий покой переходит в сон.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { keeperOf, useConnections } from "../../features/chat/api";
import { finishJob, ownerKey, pendingJobs } from "../../features/chat/results";
import { CRYSTAL_JOBS, useCrystalJobs } from "./jobs";
import { crystalSignals, useCrystalSignals } from "./signals";
import { type CrystalInput, type CrystalState, crystalState, nextChangeIn } from "./state";

const BUSY = new Set([
  "working",
  "searching",
  "organizing",
  "reading",
  "statistics",
  "reviewing",
  "answering",
]);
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

export function useCatalystCrystalState({ attention = true } = {}): { state: CrystalState; level: number } {
  const { query, session, scope, owner } = useConnections();
  const signals = useCrystalSignals();
  const client = useQueryClient();
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  const error = query.error ?? session.error;
  const [sending, setSending] = useState(false);

  // задания Каталиста (команда, обход по запросу): идут — «думает» и без открытого чата, ждут решения — «нужен человек»
  const { leader, active, waiting, running, read, held } = useCrystalJobs(scope, owner);
  const jobsKey = [CRYSTAL_JOBS, ...scope];
  // задания ушли из списка идущих: ведущий кристалл спрашивает каждое, чем оно кончилось, и даёт одну вспышку
  // «готово», только если все выполнены. Сбой, отмена, остановка по бюджету, ожидание решения или пропавший сеанс
  // приложения (задание ещё в очереди) — без вспышки.
  const runningKey = running.join(",");
  const heldKey = held.join(",");
  const person = ownerKey(session.data?.base, session.data?.agent);
  const seen = useRef({ person, ids: running });
  useEffect(() => {
    const now = runningKey ? runningKey.split(",") : [];
    const previous = seen.current.person === person ? seen.current.ids : [];
    const tracked = new Set([...previous, ...pendingJobs(person)]);
    const present = new Set([...now, ...heldKey.split(",")]);
    const gone = [...tracked].filter((id) => !present.has(id));
    seen.current = { person, ids: now };
    if (!leader || !owner || !read || !gone.length) return;
    let stale = false;
    void Promise.all(
      gone.map((id) =>
        api
          .GET("/catalyst/jobs/{id}", { params: { path: { id } } })
          .then((r) => {
            if (r.data) finishJob(id, r.data.state);
            return r.data?.state ?? null;
          })
          .catch((e) => {
            if (e instanceof ApiError && e.status === 404) finishJob(id, "cancelled");
            return null;
          }),
      ),
    ).then((states) => {
      if (!stale && states.every((s) => s === "completed")) crystalSignals.done();
    });
    return () => {
      stale = true;
    };
  }, [leader, runningKey, heldKey, person, owner, read]);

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
    attention: attention && (fromApp.attention || signals.attention),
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
