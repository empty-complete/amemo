// Состояние кристалла из данных приложения (план, §2): подключения и работа хранителя, запрос в чате, сигналы
// диктовки и чата. Само время тоже вход: «готово» гаснет через 1,2 с, долгий покой переходит в сон.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/errors";
import { keeperOf, useConnections } from "../../features/chat/api";
import { crystalSignals, useCrystalSignals } from "./signals";
import { type CrystalInput, type CrystalState, crystalState, nextChangeIn } from "./state";

const BUSY = new Set(["working", "searching", "organizing", "statistics", "reviewing"]);
const FAULT = new Set(["error", "background_error"]);

/** Входы из ответа о подключениях — отдельно от хука, чтобы проверять без сети. */
export function inputFromActivity(a: {
  keeper: boolean;
  activity?: string | null;
  offline?: boolean;
  failed?: boolean;
  sending?: boolean;
}): Pick<CrystalInput, "connected" | "error" | "running"> {
  const activity = a.activity ?? (a.keeper ? "idle" : "disconnected");
  return {
    connected: a.keeper && activity !== "disconnected",
    error: !!a.offline || !!a.failed || FAULT.has(activity),
    running: !!a.sending || BUSY.has(activity),
  };
}

export function useCatalystCrystalState(): { state: CrystalState; level: number } {
  const { query, session } = useConnections();
  const signals = useCrystalSignals();
  const client = useQueryClient();
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  const error = query.error ?? session.error;
  const [sending, setSending] = useState(false);

  // запрос Каталисту: идёт — «думает», закончился удачно — одна вспышка «готово»
  useEffect(() => {
    const cache = client.getMutationCache();
    const mine = (key: unknown) => Array.isArray(key) && key[0] === "keeper-work";
    const sync = () =>
      setSending(cache.getAll().some((m) => mine(m.options.mutationKey) && m.state.status === "pending"));
    sync();
    return cache.subscribe((e) => {
      if (!mine(e.mutation?.options.mutationKey)) return;
      sync();
      if (e.type === "updated" && e.action.type === "success") crystalSignals.done();
    });
  }, [client]);

  const fromApp = inputFromActivity({
    keeper: !!keeperOf(query.data),
    activity: query.data?.activity?.state,
    offline: paused || (error instanceof ApiError && error.status === 0),
    failed: !!error,
    sending,
  });
  const input: CrystalInput = {
    ...fromApp,
    streaming: signals.streaming,
    attention: signals.attention,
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
