import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { type AvatarState, CatalystAvatar } from "../../ui/motion/CatalystAvatar";
import { useLiveAfterChange } from "../../ui/motion/effects";
import { ThinkingMark, type ThinkingWhat } from "../../ui/motion/ThinkingMark";
import { reasonBase, useMaintenanceActions } from "../maintenance/api";
import { settingsWindow } from "../settings/store";
import {
  type Agent,
  clientName,
  historyParams,
  type KeeperTask,
  keeperOf,
  profileOf,
  type Turn,
  useConnections,
} from "./api";
import { GroupingProposal } from "./GroupingProposal";
import "./chat.css";

function Exchange({ turn, agent, onApplied }: { turn: Turn; agent: Agent; onApplied: (turn: Turn) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <li className="chat-turn">
      <p className="chat-turn__question">{turn.question}</p>
      <div className="chat-turn__reply">
        <CatalystAvatar state="default" live={false} />
        <p className="chat-turn__answer">{turn.answer}</p>
      </div>
      {turn.statistics && (
        <dl className="keeper-counts" aria-label={t("chat.statistics")}>
          {Object.entries(turn.statistics).map(([field, count]) => (
            <div key={field}>
              <dt>{t(`chat.counts.${field}`)}</dt>
              <dd>{count.toLocaleString(i18n.language)}</dd>
            </div>
          ))}
        </dl>
      )}
      {turn.sources.length > 0 && (
        <ol className="chat-sources" aria-label={t("chat.sources")}>
          {turn.sources.map((s) => (
            <li key={s.ref}>
              <Link to="/atom/$ref" params={{ ref: s.ref }} search={{ view: "human" }}>
                {s.label}
              </Link>
            </li>
          ))}
        </ol>
      )}
      {turn.grouping && (
        <GroupingProposal
          turn={turn}
          group={turn.grouping}
          slot={agent.slot}
          profile={profileOf(agent)}
          onApplied={onApplied}
        />
      )}
    </li>
  );
}

/** The orb's state for each task Catalyst is asked to do. */
const THINKING: Record<KeeperTask, ThinkingWhat> = {
  ask: "searching",
  statistics: "solving",
  organize: "connecting",
};
const BUSY = new Set(["working", "searching", "organizing", "statistics", "reviewing"]);
const SLEEP_AFTER = 10 * 60_000;

/** Catalyst's face in the panel head: working while it works, sleeping after a long idle, else looking. */
function HeadAvatar({ scope, activity }: { scope: (string | number | undefined)[]; activity?: string }) {
  const sending = useIsMutating({ mutationKey: ["keeper-work", ...scope] }) > 0;
  const working = sending || BUSY.has(activity ?? "");
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    setAsleep(false);
    if (working) return;
    const timer = window.setTimeout(() => setAsleep(true), SLEEP_AFTER);
    return () => clearTimeout(timer);
  }, [working]);
  const state: AvatarState = working ? "working" : asleep ? "sleeping" : "default";
  const live = useLiveAfterChange(state, 4000);
  return <CatalystAvatar size={32} state={state} live={state === "working" || live} />;
}

function Thread({
  agent,
  scope,
  passBlocked,
}: {
  agent: Agent;
  scope: (string | number | undefined)[];
  passBlocked: boolean;
}) {
  const { t } = useTranslation();
  const profile = profileOf(agent);
  const key = ["owner-chat", ...scope, agent.slot, profile];
  const params = historyParams(agent.slot, profile);
  const qc = useQueryClient();
  const { run } = useMaintenanceActions();
  const log = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [last, setLast] = useState<{ id: string; text: string; task: KeeperTask } | null>(null);
  const history = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/chat/conversations/{slot}", { params })),
    retry: false,
  });
  const send = useMutation({
    mutationKey: ["keeper-work", ...scope],
    mutationFn: async ({ id, text: message, task }: { id: string; text: string; task: KeeperTask }) =>
      data(
        await api.POST("/chat/conversations/{slot}", {
          params: { path: { slot: agent.slot } },
          body: { client_key: id, profile, message, task },
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: ["chat-agents", ...scope] }),
    onSuccess: (turn, variables) => {
      qc.setQueryData<{ turns: Turn[] }>(key, (old) => ({
        turns: [...(old?.turns ?? []).filter((row) => row.id !== turn.id), turn].slice(-40),
      }));
      if (variables.task === "ask") setText("");
      setLast(null);
    },
  });
  const clear = useMutation({
    mutationFn: async () => data(await api.DELETE("/chat/conversations/{slot}", { params })),
    onSuccess: (h) => {
      qc.setQueryData(key, h);
      setConfirmClear(false);
      setLast(null);
      send.reset();
    },
  });
  const onApplied = (updated: Turn) =>
    qc.setQueryData<{ turns: Turn[] }>(key, (old) =>
      old ? { turns: old.turns.map((row) => (row.id === updated.id ? updated : row)) } : old,
    );
  const blocked = send.isPending || clear.isPending || !agent.available || !history.data;
  const submit = (task: KeeperTask = "ask") => {
    const message = task === "ask" ? text : t(`chat.prompt.${task}`);
    if (!message.trim() || blocked) return;
    const value =
      last?.text === message && last.task === task ? last : { id: crypto.randomUUID(), text: message, task };
    setLast(value);
    send.mutate(value);
  };
  const n = history.data?.turns.length ?? 0;
  useEffect(() => {
    if (log.current && (n || send.isPending)) log.current.scrollTop = log.current.scrollHeight;
  }, [n, send.isPending]);
  const error = send.error ?? clear.error ?? history.error ?? run.error;
  const code = error instanceof ApiError ? error.code : null;
  return (
    <>
      <div className="chat-log" ref={log} role="log" aria-label={t("chat.conversation")} aria-live="polite">
        {history.isPending && <p role="status">{t("chat.loading")}</p>}
        <ol className="chat-turns">
          {history.data?.turns.map((turn) => (
            <Exchange key={turn.id} turn={turn} agent={agent} onApplied={onApplied} />
          ))}
        </ol>
        {send.isPending && (
          <>
            <p className="chat-turn__question">{send.variables.text}</p>
            <div className="chat-turn__reply chat-turn__reply--waiting">
              <CatalystAvatar state="working" />
              <ThinkingMark what={THINKING[send.variables.task]} label={t("chat.thinking")} />
            </div>
          </>
        )}
      </div>
      {error && (
        <p className="chat-error" role="alert">
          {code
            ? t(`chat.errors.${code}`, { defaultValue: errorText(error, t("chat.offline")) })
            : errorText(error, t("chat.offline"))}
        </p>
      )}
      {!agent.available && (
        <p role="status">
          {t(`maintenance.reason.${reasonBase(agent.reason ?? "")}`, { defaultValue: t("chat.offline") })}{" "}
          <button type="button" className="chat-link" onClick={() => settingsWindow.open("keeper")}>
            {t("keeper.settings_link")}
          </button>
        </p>
      )}
      <fieldset className="keeper-tools" aria-label={t("chat.tasks")}>
        <button type="button" disabled={blocked} onClick={() => submit("statistics")}>
          {t("chat.statistics")}
        </button>
        <button type="button" disabled={blocked} onClick={() => submit("organize")}>
          {t("chat.organize")}
        </button>
        <button
          type="button"
          disabled={blocked || passBlocked || run.isPending}
          title={t("chat.passHelp")}
          onClick={() =>
            run.mutate(undefined, {
              onSettled: () => qc.invalidateQueries({ queryKey: ["chat-agents", ...scope] }),
            })
          }
        >
          {t("chat.runPass")}
        </button>
      </fieldset>
      {(run.isSuccess || passBlocked || run.isError) && (
        <p className="keeper-run-info">
          {run.isSuccess && t("chat.passRequested")}{" "}
          <button type="button" className="chat-link" onClick={() => settingsWindow.open("keeper")}>
            {t("keeper.settings_link")}
          </button>
        </p>
      )}
      <form
        className="chat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          className="fld"
          aria-label={t("chat.question")}
          placeholder={t("chat.question")}
          value={text}
          maxLength={4000}
          disabled={send.isPending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button
          className="pillbtn"
          type="submit"
          disabled={!text.trim() || !agent.available || !history.data || send.isPending || clear.isPending}
          aria-label={t("chat.send")}
        >
          <Icon name="sendUp" />
        </button>
      </form>
      {n > 0 && (
        <div className="chat-clear">
          {confirmClear ? (
            <>
              <span>{t("chat.confirmClear")}</span>
              <button
                className="chat-link"
                type="button"
                disabled={clear.isPending}
                onClick={() => clear.mutate()}
              >
                {t("chat.clear")}
              </button>
              <button className="chat-link" type="button" onClick={() => setConfirmClear(false)}>
                {t("chat.cancel")}
              </button>
            </>
          ) : (
            <button
              className="chat-link"
              type="button"
              disabled={send.isPending}
              onClick={() => setConfirmClear(true)}
            >
              {t("chat.clear")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function AgentChat({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const { query, scope, owner, session } = useConnections();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement?.matches(".sidebar__keeper, [aria-controls=agent-chat-panel]"))
      heading.current?.focus({ preventScroll: true });
  }, []);
  const selected = keeperOf(query.data);
  return (
    <section className="agent-chat" aria-label={t("chat.title")}>
      <header className="chat-header">
        {selected && <HeadAvatar scope={scope} activity={query.data?.activity?.state} />}
        <h2 ref={heading} tabIndex={-1}>
          {t("chat.title")}
        </h2>
        {onClose && (
          <button type="button" className="chat-link" onClick={onClose} aria-label={t("chat.close")}>
            <Icon name="cross" />
          </button>
        )}
      </header>
      {session.isPending ? (
        <p role="status">{t("chat.loading")}</p>
      ) : session.isError ? (
        <p role="alert">{errorText(session.error, t("chat.offline"))}</p>
      ) : !owner ? (
        <p>{t("chat.owner")}</p>
      ) : query.error ? (
        <p role="alert">{errorText(query.error, t("chat.offline"))}</p>
      ) : selected ? (
        <>
          <p className="keeper-profile">
            {clientName(selected.client)} · {selected.model}
          </p>
          <Thread
            key={JSON.stringify([...scope, selected.slot, profileOf(selected)])}
            agent={selected}
            passBlocked={
              !!query.data?.paused ||
              query.data?.activity?.state === "organizing" ||
              query.data?.activity?.state === "reviewing"
            }
            scope={scope}
          />
        </>
      ) : query.isPending ? (
        <p role="status">{t("chat.loading")}</p>
      ) : (
        <div className="chat-empty">
          <p>{t("chat.empty")}</p>
          <button className="pillbtn" type="button" onClick={() => settingsWindow.open("keeper")}>
            {t("chat.connect")}
          </button>
        </div>
      )}
    </section>
  );
}
