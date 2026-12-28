// Панель Каталиста: заголовок (знак, имя, модель, значки «новый чат», «чаты», «вопросы», «закрыть»), переписка
// открытого чата, подсказки «что спросить» и поле вопроса. Чаты, вопросы и слова — в той же панели вместо переписки.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, cure, errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { CatalystPass } from "../../ui/crystal/pass/CatalystPass";
import { IconButton } from "../../ui/IconButton";
import { ProviderMark, providerOfAgent } from "../../ui/ProviderMark";
import { RecordCards } from "../../ui/RecordCard";
import { useCopy } from "../../ui/useCopy";
import { reasonBase } from "../maintenance/api";
import { settingsWindow } from "../settings/store";
import { Answer } from "./Answer";
import { Attachments, PagesRead } from "./Attachments";
import {
  type Agent,
  historyParams,
  keeperOf,
  profileOf,
  type Turn,
  useConnections,
  useStarters,
  useThreads,
} from "./api";
import type { ComposerHandle } from "./Composer";
import { chatError } from "./chatError";
import { bindNewThread, draft, draftKey, ownerKey, updateDraft } from "./context";
import { DialogueComposer } from "./DialogueComposer";
import { DialogueHistory } from "./DialogueHistory";
import { type ChatFiles, type Chip, deliveryPending, forgetDelivery, useAttachments } from "./files";
import { GroupingProposal } from "./GroupingProposal";
import { langOf, starter, type Task } from "./glossary";
import { PassButton, PassStatus } from "./Pass";
import { PendingDecisions } from "./PendingDecisions";
import { Questions } from "./Questions";
import { ResearchFinding } from "./ResearchOffer";
import { RevisionLibrary } from "./RevisionReport";
import { citedAll, listed } from "./render";
import { rememberRetry, seenJob, takeRequest, useRequest, useResult } from "./results";
import { StatsCard } from "./Stats";
import { CatalystAvatar, CatalystHero, WaitingIndicator } from "./slots";
import { Threads } from "./Threads";
import "./i18n/load";
import "./chat.css";

// пары дубликатов с окном объединения грузятся, только когда Каталист их нашёл (бюджет size-limit)
const DuplicatePairs = lazy(() => import("./DuplicatePairs").then((m) => ({ default: m.DuplicatePairs })));

type Ask = {
  id: string;
  text: string;
  task: Task;
  thread: string | null;
  fromField: boolean;
  files?: string[];
  repeated?: boolean;
  repeat?: Chip[];
};
type History = components["schemas"]["ChatHistory"];

/** Записи ответа карточками: процитированные списком; без цитат вовсе — все источники. Одиночная ссылка внутри
 * предложения — плашка в тексте (render.ts), карточкой она не повторяется. */
function cardsOf(turn: Turn) {
  const all = citedAll(turn.answer);
  const picked = (all.length ? listed(turn.answer) : turn.sources.map((_, i) => i)).flatMap((i) =>
    turn.sources[i] ? [turn.sources[i]] : [],
  );
  return picked.map((s) => ({ ref: s.ref, summary: { label: s.label, snippet: s.snippet, event: s.event } }));
}

function Exchange({
  turn,
  files,
  agent,
  onApplied,
  onRetry,
  canRetry,
}: {
  turn: Turn;
  files?: Chip[];
  agent: Agent;
  onApplied: (turn: Turn) => void;
  onRetry: () => void;
  canRetry: boolean;
}) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("chat.copy_failed"));
  const cards = useMemo(() => cardsOf(turn), [turn]);
  return (
    <li className="chat-turn">
      <div className="chat-q">
        <Attachments files={files} />
        {turn.question}
      </div>
      <div className="chat-a">
        <CatalystAvatar size="message" />
        <div className="chat-a__body">
          {turn.withheld ? (
            <p className="chat-withheld">{t("chat.withheld")}</p>
          ) : (
            <Answer text={turn.answer} sources={turn.sources} />
          )}
          <PagesRead files={turn.files} />
          {turn.statistics && <StatsCard stats={turn.statistics} />}
          {turn.duplicates && turn.duplicates.length > 0 && (
            <Suspense fallback={null}>
              <DuplicatePairs pairs={turn.duplicates} />
            </Suspense>
          )}
          <RecordCards items={cards} label={t("chat.cards")} />
          {turn.grouping && (
            <GroupingProposal
              turn={turn}
              group={turn.grouping}
              slot={agent.slot}
              profile={profileOf(agent)}
              onApplied={onApplied}
            />
          )}
          <div className="chat-actions">
            <IconButton
              icon="copy"
              label={t("chat.copy")}
              placement="top"
              onPress={() => void copy(turn.answer, t("chat.copied"))}
            />
            <IconButton
              icon="refresh"
              label={t("chat.retry")}
              placement="top"
              isDisabled={!canRetry}
              onPress={onRetry}
            />
            <span className="chat-actions__note" aria-live="polite">
              {message}
            </span>
          </div>
        </div>
      </div>
    </li>
  );
}

function Chips({
  label,
  items,
  onPick,
}: {
  label: string;
  items: { key: string; text: string; task: Task }[];
  onPick: (text: string, task: Task) => void;
}) {
  if (!items.length) return null;
  return (
    <ul className="chat-chips" aria-label={label}>
      {items.map((item) => (
        <li key={item.key}>
          <button type="button" className="chat-chip" onClick={() => onPick(item.text, item.task)}>
            {item.text}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** «Обновить» under a line that a new load of the page cures (errors.ts, cure). */
function ReloadPage() {
  const { t } = useTranslation();
  return (
    <button type="button" className="chat-textbtn reload-page" onClick={() => window.location.reload()}>
      {t("region.reload")}
    </button>
  );
}

function Conversation({
  files,
  agent,
  scope,
  thread,
  onThread,
  threadsKey,
  passBlocked,
  stage,
  owner,
}: {
  files: ChatFiles;
  agent: Agent;
  scope: (string | number | undefined)[];
  thread: string | null;
  onThread: (id: string) => void;
  threadsKey: unknown[];
  passBlocked: boolean;
  stage: string | null;
  owner: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const profile = profileOf(agent);
  const keyOf = (id: string) => ["owner-chat", ...scope, agent.slot, id];
  const qc = useQueryClient();
  const log = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const [attempt, setLast] = useState<Ask | null>(null);
  const pending = files.pending;
  const local = attempt?.thread === thread || files.failure?.scoped ? undefined : files.failure;
  const last: Ask | null = local
    ? {
        id: files.failedKey ?? "",
        text: local.text,
        task: "ask",
        thread,
        files: local.ids,
        fromField: !local.repeat,
        repeat: local.repeat,
      }
    : attempt;
  const history = useQuery<History>({
    queryKey: keyOf(thread ?? "new"),
    queryFn: async () =>
      thread
        ? data(
            await api.GET("/chat/conversations/{slot}", {
              params: historyParams(agent.slot, profile, thread),
            }),
          )
        : { thread: null, turns: [] },
    retry: false,
  });
  const turns = history.data?.turns ?? [];
  const send = useMutation({
    mutationKey: ["keeper-work", ...scope],
    mutationFn: async (ask: Ask) =>
      data(
        await api.POST("/chat/conversations/{slot}", {
          params: { path: { slot: agent.slot } },
          body: {
            client_key: ask.id,
            profile,
            message: ask.text,
            task: ask.task,
            ...(ask.files?.length ? { files: ask.files } : {}),
            ...(ask.repeated ? { repeat_pictures: true } : {}),
            ...(ask.thread ? { thread: ask.thread } : {}),
          },
        }),
      ),
    onMutate: () => rememberRetry(owner, profile),
    onError: (error, ask) => {
      const saved = error instanceof ApiError ? error.extra.question_thread : undefined;
      let targetThread = ask.thread;
      if (!ask.thread && ask.files?.length && typeof saved === "string") {
        const target = draftKey(owner, saved);
        if (!draft(target).text && !draft(target).entries?.length) {
          targetThread = saved;
          files.bind(target);
          bindNewThread(owner, saved);
          onThread(saved);
        }
        void qc.invalidateQueries({ queryKey: threadsKey });
      }
      rememberRetry(owner, profile, (): Promise<unknown> => {
        if (!ask.files?.length) return files.sendText(ask.text, () => send.mutateAsync(ask));
        return files.retry((ids) => send.mutateAsync({ ...ask, thread: targetThread, files: ids }));
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["chat-agents", ...scope] }),
    onSuccess: (turn, ask) => {
      if (ask.files) files.received(ask.files, turn.files);
      qc.setQueryData<History>(keyOf(turn.thread), (old) => ({
        thread: null,
        ...old,
        unanswered: old?.unanswered?.filter((q) => q.id !== ask.id),
        turns: [...(old?.turns ?? []).filter((row) => row.id !== turn.id), turn].slice(-100),
      }));
      void qc.invalidateQueries({ queryKey: threadsKey });
      setLast(null);
      // Повтор из строки может прийти, когда у чата уже есть свой черновик или панель закрыта.
      const target = draft(draftKey(owner, turn.thread));
      if (ask.thread || (!target.text && !target.entries?.length)) {
        const key = draftKey(owner, ask.thread);
        if (ask.fromField && draft(key).text === ask.text) updateDraft(key, { text: "", entries: null });
        if (!ask.thread) bindNewThread(owner, turn.thread);
      }
      if (!ask.thread) onThread(turn.thread);
    },
  });
  // ошибка одного чата не видна в другом
  const reset = send.reset;
  useEffect(() => {
    if (thread !== send.variables?.thread && !send.isPending) reset();
  }, [thread, reset, send.variables?.thread, send.isPending]);
  const busy = !!pending || send.isPending || !agent.available || !history.data;
  const submit = (
    message: string,
    task: Task = "ask",
    fromField = false,
    repeat?: Chip[],
    savedKey?: string,
  ) => {
    if (!message.trim() || busy) return;
    const ask = (ids: string[], repeated = false) => {
      const same =
        last?.text === message && last.task === task && last.thread === thread && !last.files?.length;
      const id = ids.length
        ? files.clientKey([message, task, repeated], savedKey)
        : (savedKey ?? (same && last ? last.id : crypto.randomUUID()));
      const value = { id, text: message, task, thread, fromField, files: ids, repeated };
      setLast({ ...value, repeat });
      return send.mutateAsync(value);
    };
    // A suggested question must never send a file waiting in the field.
    const reuse = !fromField && (task !== "ask" || files.chips.length > 0) ? [] : undefined;
    void files.send(message, false, ask, repeat ?? reuse);
    composer.current?.focus();
  };
  const onApplied = (updated: Turn) =>
    qc.setQueryData<History>(keyOf(updated.thread), (old) =>
      old ? { ...old, turns: old.turns.map((row) => (row.id === updated.id ? updated : row)) } : old,
    );
  // неудачный вопрос остаётся на месте, с ошибкой под ним; первые вопросы тогда не показываются
  const lastTurn = turns.at(-1);
  const saved =
    stage === "error" && !pending && !local && !send.isPending && !send.isError
      ? history.data?.unanswered?.findLast(
          (q) =>
            q.state === "failed" && (!lastTurn || Date.parse(q.created_at) > Date.parse(lastTurn.created_at)),
        )
      : undefined;
  const failed: Ask | null = saved
    ? {
        id: saved.id,
        text: saved.question,
        task: saved.task,
        thread: saved.thread,
        fromField: false,
        repeat: files.show(saved.files),
      }
    : (local || send.isError) && last && last.thread === thread
      ? last
      : null;
  // empty: no legacy turns and no Catalyst requests in this thread. A thread started by a Catalyst request has no
  // legacy turns, yet it is a conversation; a thread whose turns a policy change hid is empty again.
  const [dialogueItems, setDialogueItems] = useState<number | null>(null);
  const empty = !turns.length && !pending && !send.isPending && !failed && (!thread || dialogueItems === 0);
  const starters = useStarters(scope, empty && !!history.data);
  const n = turns.length;
  // новый ответ читается с начала: переписка прокручивается к последнему вопросу; во время ответа — вниз
  useEffect(() => {
    const el = log.current;
    if (!el || !(n || send.isPending || pending || saved)) return;
    const turn =
      send.isPending || pending || saved
        ? null
        : [...el.querySelectorAll<HTMLElement>(".chat-turns > .chat-turn:not(.chat-turn--pending)")].at(-1);
    el.scrollTop = turn ? turn.offsetTop - 4 : el.scrollHeight;
  }, [n, send.isPending, pending, saved]);
  const scrollKey = draftKey(owner, thread);
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    const saved = draft(scrollKey).scroll;
    if (saved) el.scrollTop = saved;
    const save = () => updateDraft(scrollKey, { scroll: el.scrollTop });
    el.addEventListener("scroll", save);
    return () => el.removeEventListener("scroll", save);
  }, [scrollKey]);
  const error = local?.error ?? send.error ?? history.error;
  const errorWords = saved
    ? t(`chat.errors.${saved.reason}`, { defaultValue: t("statusbar.failed") })
    : error
      ? chatError(error, last?.repeat?.some((file) => file.kind === "image") ? 5 : 20)
      : "";
  const help = cure(errorWords);
  const code = error instanceof ApiError ? error.code : null;
  const onChip = !last?.repeat && !!code && files.chips.some((c) => c.problem === code);
  const retryChanged =
    !last?.repeat &&
    !!last?.files?.length &&
    JSON.stringify(last.files) !== JSON.stringify(files.chips.map((c) => c.attempted));
  const followups =
    !send.isPending && !send.error && !local && !saved && lastTurn
      ? lastTurn.followups.map((q, i) => ({ key: `${lastTurn.id}-${i}`, text: q, task: "ask" as const }))
      : [];
  const firsts = (starters.data?.starters ?? []).flatMap((id) => {
    const s = starter(id, lang);
    return s ? [{ key: id, ...s }] : [];
  });
  return (
    <>
      <div className="chat-log" ref={log} role="log" aria-label={t("chat.conversation")} aria-live="polite">
        {history.isPending && <p role="status">{t("chat.loading")}</p>}
        {empty && history.data && (
          <div className="chat-start">
            <CatalystHero withPass />
            <p className="chat-greeting">{t("chat.greeting")}</p>
            <Chips label={t("chat.suggestions")} items={firsts} onPick={submit} />
            <PassButton disabled={!agent.available || passBlocked} />
          </div>
        )}
        <ol className="chat-turns">
          {turns.map((turn) => (
            <Exchange
              key={turn.id}
              turn={turn}
              files={files.show(turn.files)}
              agent={agent}
              onApplied={onApplied}
              canRetry={
                !busy && !files.show(turn.files)?.some((f) => f.missing || (f.kind === "image" && !f.blob))
              }
              onRetry={() => submit(turn.question, turn.task, false, files.show(turn.files) ?? [])}
            />
          ))}
          <DialogueHistory
            owner={owner}
            thread={thread}
            onItems={setDialogueItems}
            onEdit={() => composer.current?.focus()}
          />
          <PendingDecisions scope={scope} thread={thread} />
        </ol>
        {(send.isPending || pending) && (
          <div className="chat-turn chat-turn--pending">
            <div className="chat-q">
              <Attachments files={pending?.chips} uploading={pending?.uploading} />
              {pending?.text ?? send.variables?.text}
            </div>
            <WaitingIndicator stage={stage} />
          </div>
        )}
        {failed && (
          <div className="chat-turn">
            <div className="chat-q">
              <Attachments files={failed.repeat} />
              {failed.text}
            </div>
          </div>
        )}
        {!send.isPending && !pending && (
          <Chips label={t("chat.followups")} items={followups} onPick={submit} />
        )}
      </div>
      {(saved || (!!error && !onChip)) && (
        <div className="chat-error" role="alert">
          <p>{errorWords}</p>
          {help === "reload" && <ReloadPage />}
          {failed && help === "retry" && (
            <button
              type="button"
              className="chat-textbtn"
              disabled={
                busy ||
                failed.repeat?.some((f) => f.missing || (f.kind === "image" && !f.blob)) ||
                (!saved && (retryChanged || (!failed.repeat && files.chips.some((c) => !!c.problem))))
              }
              onClick={() => {
                if (failed.repeat) submit(failed.text, failed.task, false, failed.repeat, failed.id);
                else if (failed.files?.length) submit(failed.text, failed.task, true);
                else {
                  setLast(failed);
                  void files.sendText(failed.text, () => send.mutateAsync(failed)).catch(() => undefined);
                }
              }}
            >
              {t("chat.retry_send")}
            </button>
          )}
        </div>
      )}
      {!agent.available && (
        <p className="chat-note" role="status">
          {t(`maintenance.reason.${reasonBase(agent.reason ?? "")}`, { defaultValue: t("chat.offline") })}{" "}
          <button type="button" className="chat-textbtn" onClick={() => settingsWindow.open("keeper")}>
            {t("keeper.settings_link")}
          </button>
        </p>
      )}
      <CatalystPass line={false} />
      <PassStatus />
      <DialogueComposer
        owner={owner}
        composerRef={composer}
        thread={thread}
        files={auth.token() ? undefined : files}
        onLegacy={(text) => submit(text, "ask", true)}
        legacySending={send.isPending && send.variables.thread === thread}
        legacyReady={!busy}
        onThread={onThread}
        threadsKey={threadsKey}
      />
    </>
  );
}

/** Not connected: the same three parts as a chat (header, one scrolling log, the field at the bottom). The log holds
 * the crystal, the sentence, the history and the questions; the crystal is small once something stands below it. */
function Disconnected({
  owner,
  thread,
  scope,
  onThread,
  threadsKey,
}: {
  owner: string;
  thread: string | null;
  scope: (string | number | undefined)[];
  onThread: (id: string) => void;
  threadsKey: unknown[];
}) {
  const { t } = useTranslation();
  const [items, setItems] = useState<number | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const connect = (
    <Button size="sm" onPress={() => settingsWindow.open("keeper")}>
      {t("chat.connect")}
    </Button>
  );
  return (
    <>
      <div className="chat-log chat-empty" role="log" aria-label={t("chat.conversation")}>
        {items ? <CatalystHero size="small" /> : <CatalystHero />}
        <p className={items ? undefined : "chat-empty__lead"}>{t("chat.empty")}</p>
        {/* the way out stands under the sentence; once a history fills the log it waits at the foot instead */}
        {!items && connect}
        <ol className="chat-turns">
          <DialogueHistory
            owner={owner}
            thread={thread}
            onItems={setItems}
            onEdit={() => composer.current?.focus()}
          />
          <PendingDecisions scope={scope} thread={thread} />
        </ol>
      </div>
      <div className="chat-foot">
        <DialogueComposer
          owner={owner}
          composerRef={composer}
          thread={thread}
          onThread={onThread}
          threadsKey={threadsKey}
          legacyReady={false}
          contextOnly
        />
        {!!items && connect}
      </div>
    </>
  );
}

type View = "chat" | "threads" | "questions";

const selectedThreads = new Map<string, string | null>();

export function AgentChat({
  onClose,
  centered = false,
  onLayout,
}: {
  onClose?: () => void;
  centered?: boolean;
  onLayout?: () => void;
}) {
  const { t } = useTranslation();
  const { query, scope, owner, session, key: queryKeyAgents } = useConnections();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement?.matches(".sidebar__keeper, [aria-controls=agent-chat-panel]"))
      heading.current?.focus({ preventScroll: true });
  }, []);
  const selected = keeperOf(query.data);
  const qc = useQueryClient();
  const [view, setView] = useState<View>("chat");
  const ownerId = ownerKey(session.data?.base, session.data?.agent);
  const threads = useThreads("linker", scope, owner);
  const list = threads.query.data?.threads ?? [];
  // Первый ответ даёт новому чату имя, но не меняет сам разговор.
  const [choice, setChoice] = useState<{ owner: string; id: string | null; room: number }>();
  const openTalk = useCallback(
    (id: string | null, bind = false) => {
      selectedThreads.set(ownerId, id);
      setChoice((old) => {
        if (old?.owner === ownerId && old.id === id) return old;
        const room = old?.room ?? 0;
        return { owner: ownerId, id, room: bind ? room : room + 1 };
      });
    },
    [ownerId],
  );
  const ready = choice?.owner === ownerId;
  const current = ready ? choice.id : null;
  const room = JSON.stringify([ownerId, choice?.room]);
  const files = useAttachments(!!selected?.pictures, room, ready ? draftKey(ownerId, current) : undefined);
  // Ответ видит только тот, кто всё ещё в этом разговоре, даже если панель открыли заново.
  useEffect(() => {
    if (ready && current === null && files.assigned) openTalk(files.assigned, true);
  }, [ready, current, files.assigned, openTalk]);
  const initial = threads.query.data;
  const refreshing = threads.query.isFetching;
  useEffect(() => {
    if (!owner || ready || !initial) return;
    const saved = selectedThreads.get(ownerId);
    const key = draftKey(ownerId, null);
    const unsent = draft(key);
    // после перезагрузки страницы (saved ещё нет) первым открывается чат, в поле которого есть текст
    const typed = (id: string) => !!draft(draftKey(ownerId, id)).text;
    const resume =
      (saved === null && (!!unsent.text || !!unsent.entries?.length || deliveryPending(key))) ||
      (saved === undefined && !!unsent.text);
    // Пока панель была закрыта, первый ответ мог добавить чат в начало списка.
    if (!resume && saved === null && refreshing) return;
    const found = initial.threads.find((t) => (saved === undefined ? typed(t.id) : t.id === saved));
    openTalk(resume ? null : (found?.id ?? initial.threads[0]?.id ?? null));
  }, [owner, ownerId, ready, initial, refreshing, openTalk]);
  const result = useResult(ownerId);
  const request = useRequest(ownerId);
  const panel = useRef<HTMLElement>(null);
  const retry = query.data?.activity?.state === "error";
  const refreshThreads = threads.query.refetch;
  const [base, generation] = scope;
  useEffect(() => {
    if (result) seenJob(result.id);
  }, [result]);
  useEffect(() => {
    if (!request) return;
    setView("chat");
    if (query.isPending) return;
    if (retry || request.thread) {
      // Чат мог исчезнуть при очистке, а прежняя служба не называет его вовсе.
      let closed = false;
      void refreshThreads().then(({ data, isSuccess }) => {
        if (closed) return;
        if (isSuccess) {
          const found = data.threads.find((t) => t.id === request.thread);
          const id = found?.id ?? data.threads[0]?.id ?? null;
          openTalk(id);
          if (id) void qc.invalidateQueries({ queryKey: ["owner-chat", base, generation, "linker", id] });
        }
        takeRequest(request);
      });
      return () => {
        closed = true;
      };
    }
    if (view === "chat" && ready) {
      panel.current?.querySelector<HTMLTextAreaElement>(".chat-compose textarea")?.focus();
      takeRequest(request);
    }
  }, [request, view, ready, openTalk, query.isPending, retry, refreshThreads, qc, base, generation]);
  const effort = (selected as { effort?: string | null } | undefined)?.effort;
  const mark = selected ? providerOfAgent(`model:${selected.client}`) : null;
  const toggle = (next: View) => setView((v) => (v === next ? "chat" : next));
  const loadError = (message: string, refetch: () => void) => (
    <div className="chat-error" role="alert">
      <p>{message}</p>
      {cure(message) === "reload" && <ReloadPage />}
      {cure(message) === "retry" && (
        <button type="button" className="chat-textbtn" onClick={() => void refetch()}>
          {t("chat.retry_send")}
        </button>
      )}
    </div>
  );
  return (
    <section
      ref={panel}
      className="agent-chat"
      aria-label={t("chat.title")}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.repeat) return;
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (view !== "chat") {
          e.stopPropagation();
          setView("chat");
        } else if (onClose && e.target instanceof Element && e.target.closest(".chat-compose")) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="chat-header">
        <CatalystAvatar size="header" />
        <div className="chat-header__name">
          <h2 ref={heading} tabIndex={-1}>
            {t("chat.title")}
          </h2>
        </div>
        <div className="chat-header__tools">
          {owner && (
            <>
              <IconButton
                icon="compose"
                label={t("chat.new")}
                onPress={() => {
                  openTalk(null);
                  setView("chat");
                }}
              />
              <IconButton
                icon="history"
                label={t("chat.threads")}
                aria-pressed={view === "threads"}
                onPress={() => toggle("threads")}
              />
            </>
          )}
          <IconButton
            icon="help"
            label={t("chat.help")}
            aria-pressed={view === "questions"}
            onPress={() => toggle("questions")}
          />
          {onLayout && (
            // an icon like the other tools: the Russian words did not fit one row of the default 400 px panel
            <IconButton
              icon={centered ? "sidebar" : "center"}
              label={t(centered ? "dialogue.side" : "dialogue.center")}
              onPress={onLayout}
            />
          )}
          {onClose && <IconButton icon="cross" label={t("chat.close")} onPress={onClose} />}
        </div>
        {selected && (
          <p className="chat-model">
            {mark && <ProviderMark id={mark} size={20} className="provmark--inline" />}
            <span>
              {[selected.model, effort && t(`chat.effort.${effort}`, { defaultValue: effort })]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </p>
        )}
      </header>
      {result && result.thread !== current && (
        <button
          type="button"
          className="chat-textbtn"
          onClick={() => {
            openTalk(result.thread);
            setView("chat");
          }}
        >
          {t("statusbar.ready", { title: result.title })}
        </button>
      )}
      {view !== "chat" && (
        <div className="chat-subhead">
          <IconButton icon="back" label={t("chat.back")} onPress={() => setView("chat")} />
          <h3>{view === "threads" ? t("chat.threads") : t("chat.help")}</h3>
        </div>
      )}
      {view === "questions" ? (
        <div className="chat-log">
          <Questions />
        </div>
      ) : session.isPending ? (
        <p role="status">{t("chat.loading")}</p>
      ) : session.isError ? (
        <p role="alert">{errorText(session.error, t("chat.offline"))}</p>
      ) : !owner ? (
        <p className="chat-note">{t("chat.owner")}</p>
      ) : query.error ? (
        loadError(errorText(query.error, t("chat.offline")), query.refetch)
      ) : view === "threads" ? (
        <div className="chat-log">
          <RevisionLibrary
            owner={ownerId}
            renderResearch={({ report, topic, claim }) => (
              <ResearchFinding
                key={report + topic}
                thread={null}
                claim={claim}
                finding={{ report, topic }}
                onStart={(id) => {
                  openTalk(id);
                  setView("chat");
                  void qc.invalidateQueries({ queryKey: threads.key });
                }}
              />
            )}
          />
          <Threads
            slot={selected?.slot ?? "linker"}
            threads={list}
            listKey={threads.key}
            open={current}
            onOpen={(id) => {
              openTalk(id);
              setView("chat");
            }}
            onDeleted={(id) => {
              forgetDelivery(draftKey(ownerId, id));
              if (id === current) openTalk(null);
              if (selected && query.data?.activity?.thread === id) {
                rememberRetry(ownerId, profileOf(selected));
              }
              void qc.invalidateQueries({ queryKey: queryKeyAgents });
            }}
          />
        </div>
      ) : threads.query.error && !ready ? (
        loadError(chatError(threads.query.error), refreshThreads)
      ) : selected && ready ? (
        <Conversation
          key={room}
          agent={selected}
          files={files}
          thread={current}
          onThread={files.assign}
          threadsKey={threads.key}
          passBlocked={
            !!query.data?.paused ||
            query.data?.activity?.state === "organizing" ||
            query.data?.activity?.state === "reviewing"
          }
          stage={query.data?.activity?.state ?? null}
          scope={scope}
          owner={ownerId}
        />
      ) : query.isPending || !ready ? (
        <p role="status">{t("chat.loading")}</p>
      ) : (
        <Disconnected
          owner={ownerId}
          thread={current}
          scope={scope}
          onThread={files.assign}
          threadsKey={threads.key}
        />
      )}
    </section>
  );
}
