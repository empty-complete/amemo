import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";
import { usd } from "../../ui/format";
import { PROVIDERS_KEY } from "../keeper/api";
import { settingsWindow } from "../settings/store";
import { Acts } from "./Card";
import "./ResourceDecision.css";
import { asks, budgetText, type DialogueJob, heldText, jobLimit, waitKind, when } from "./jobState";

type Action = "confirm" | "wait" | "resume" | "cancel";

/** A step by its role's name (or the team's own label), never its code. */
export function stepName(
  t: (key: string, o?: Record<string, unknown>) => string,
  s: { role: string; label?: string },
) {
  return s.label && s.label !== s.role ? s.label : t(`search.writerRole.${s.role}`, { defaultValue: s.role });
}

/** The focus moves only when it was not taken elsewhere: still in the answered block, or lost to the page body. */
function lost(box: Element | null) {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected || !!box?.contains(active);
}

function focusOn(target: Element | null | undefined) {
  if (!(target instanceof HTMLElement)) return;
  if (!target.matches("button, a, input, select, textarea, [tabindex]")) target.tabIndex = -1;
  target.focus();
}

const PROGRAMS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };
// another try of these can end otherwise; for the others only a key or a number helps
const TRIED = ["provider_limit", "provider_refused", "provider_failed", "provider_timeout"];
// asked before any try: only another number or another connection helps
const COUNTED = ["runs_limit", "key_budget"];
const AGAIN = ["replan_limit", "ready"];

/** Stop first, then the ways forward, the paid one last: ResourceDecision.test.tsx has a table of every state.
 *  A report without a paid option can retry its subscription at once. */
export function ResourceDecision({
  job,
  refresh,
  title,
  after,
  resume = false,
  showModel = false,
}: {
  job: DialogueJob;
  refresh: () => void;
  title?: string;
  after?: () => Element | null;
  resume?: boolean;
  showModel?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const price = useId();
  const [keys] = useState(() => new Map<string, string>());
  const client = useQueryClient();
  const decide = useMutation({
    mutationFn: async ({ action }: { action: Action; version: number }) => {
      const offer = job.proposal;
      if (!offer && action !== "cancel" && action !== "resume") return;
      const key = [job.id, job.version, offer?.id, action].join("/");
      const actionKey = keys.get(key) ?? crypto.randomUUID();
      keys.set(key, actionKey);
      return data(
        await api.POST("/catalyst/jobs/{id}/actions", {
          params: { path: { id: job.id } },
          body: {
            action,
            action_key: actionKey,
            expected_version: job.version,
            ...(offer ? { proposal_id: offer.id } : {}),
          },
        }),
      );
    },
    // a failed answer forgets where the focus was to go: a later change of the job must not take it from the field
    // the person is typing in
    onError: () => {
      answered.current = null;
    },
    onSettled: () => {
      refresh();
      // the crystal stops waiting (or starts thinking) at once, not at its next poll
      void client.invalidateQueries({ queryKey: [CRYSTAL_JOBS] });
    },
  });
  // the time of the next try is read against a clock that moves while the page stays open («завтра» after midnight,
  // «сейчас» once the time has passed)
  const [now, setNow] = useState(() => Date.now());
  const retryAt = job.proposal?.retry;
  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, [retryAt]);
  // After an answer from the keyboard the focus stays in the turn: on the block with its new state, or on the turn's
  // state line when the block is gone.
  const box = useRef<HTMLFieldSetElement>(null);
  const answered = useRef<{ version: number; around: Element | null } | null>(null);
  const afterRef = useRef(after);
  afterRef.current = after;
  useEffect(() => {
    const sent = answered.current;
    if (!sent || sent.version === job.version) return;
    answered.current = null;
    if (!lost(box.current)) return;
    focusOn(
      (box.current?.isConnected ? box.current : null) ??
        afterRef.current?.() ??
        sent.around?.querySelector("[role=status]"),
    );
  }, [job.version]);
  // the answered job can leave the list (Settings) or the part around the block (the report after «Остановить»):
  // then the parent's place takes the focus
  useEffect(
    () => () => {
      if (!answered.current) return;
      answered.current = null;
      setTimeout(() => {
        if (lost(null)) focusOn(afterRef.current?.());
      }, 0);
    },
    [],
  );
  const p = job.proposal;
  const signIn = p?.switch === "provider_refused" && p.waiting !== "retry";
  // A login opens outside amemo. Read its result on return, even if the settings are already closed.
  useQuery({
    queryKey: PROVIDERS_KEY,
    enabled: signIn && !p?.signed_in && asks(job),
    queryFn: async () => data(await api.GET("/chat/providers", { params: { query: { refresh: true } } })),
    refetchOnWindowFocus: "always",
    retry: false,
  });
  if (!asks(job)) return null;
  const waiting = p?.waiting && job.state === "waiting_budget" ? p.waiting : null;
  const renewed = waiting && (p?.switch === "amount_spent" || p?.switch === "key_changed");
  const held = p ? null : (job.held ?? null);
  const interrupted = p ? [] : job.steps.filter((step) => step.reason === "unconfirmed_dispatch");
  const refused = job.steps.filter((step) => step.reason && step.reason === p?.switch).at(-1);
  const refusedClient = refused?.connection.client ?? p?.signin_clients?.[0];
  const program = PROGRAMS[refusedClient ?? ""] ?? t("dialogue.resource.programs");
  const connected = signIn && p?.signed_in;
  const noModel =
    held === "connection_required" || (!p && !held && !interrupted.length && job.state === "waiting_user");
  const said = () => {
    if (!p) return null;
    if (connected) return t("dialogue.resource.waiting_soon");
    const clock = Math.max(now, Date.now());
    const limit = jobLimit(t, job);
    if (waiting && p.late && !signIn)
      return p.retry
        ? t("dialogue.resource.switch_late", { limit, when: when(t, i18n.language, p.retry, clock, true) })
        : t("dialogue.resource.switch_late_unknown", { limit });
    if (!waiting && p.switch === "provider_limit") return limit;
    const ahead = !!waiting && !!p.retry && p.retry * 1000 > clock;
    if (!waiting && p.switch === "key_budget") return budgetText(t, job.intent);
    if (!waiting || (signIn && !ahead)) return t(`dialogue.resource.switch_${p.switch}`, { program });
    if (!p.retry || !ahead) return t(`dialogue.resource.${p.will_ask ? "asking_soon" : "waiting_soon"}`);
    // a passing failure is tried again by itself, whatever stood in the way; a key nobody agreed to is only offered
    const kind = waiting === "retry" ? "waiting_client" : p.will_ask ? "waiting_ask" : waitKind(p.switch);
    const time = when(t, i18n.language, p.retry, clock, kind === "waiting_subscription");
    if (renewed && !job.steps.some((step) => step.reason === "provider_limit"))
      return t("dialogue.resource.waiting_until", { when: time });
    if (kind === "waiting_subscription" && p.retry_estimated)
      return t("dialogue.resource.waiting_estimated", { limit, when: time });
    if (kind === "waiting_subscription" && job.intent === "deep_revision")
      return t("dialogue.resource.waiting_revision", { limit, when: time });
    return t(`dialogue.resource.${kind}`, { when: time, program, limit });
  };
  const send = (action: Action) => {
    // repeated presses while the answer is sent are ignored; the button keeps the focus
    if (decide.isPending) return;
    answered.current = {
      version: job.version,
      around: box.current?.closest("section, article, li") ?? box.current?.parentElement ?? null,
    };
    decide.mutate({ action, version: job.version });
  };
  const busy = decide.isPending || undefined;
  const outlined = { size: "sm", type: "button", variant: "outline", "aria-disabled": busy } as const;
  // the key is offered wherever the question names it, unless it was agreed already or the sign-in is back
  const paid = !connected && !!p?.clients.length && (!waiting || job.switch !== "paid");
  // the service itself tries a job it holds, each minute: a press adds only a new count of its plans, or the
  // person's yes to a check that can spend
  const canResume = !p
    ? held
      ? AGAIN.includes(held) && (job.state === "paused" || job.state === "waiting_budget")
      : resume && job.state === "waiting_budget"
    : waiting
      ? signIn || (resume && !paid && !p.late && !p.will_ask)
      : connected || (p.manual ? !COUNTED.includes(p.switch) : !signIn && TRIED.includes(p.switch));
  return (
    <fieldset ref={box} className="resource-decision" aria-label={title ?? t("dialogue.resource.question")}>
      {title && <p className="resource-decision__job">{title}</p>}
      {p ? (
        <p>{said()}</p>
      ) : held ? (
        <p>{heldText(t, held)}</p>
      ) : job.state === "queued" ? (
        <p>{t("dialogue.no_session")}</p>
      ) : job.state === "waiting_budget" ? (
        <p>{t("dialogue.states.waiting_budget")}</p>
      ) : interrupted.length ? (
        interrupted.map((step) => (
          <p key={step.attempt_id}>
            {t(showModel ? "dialogue.resource.interrupted" : "dialogue.resource.interrupted_talk", {
              step: stepName(t, step),
              model: step.connection.model ?? step.connection.client,
            })}
          </p>
        ))
      ) : (
        <p>{t("dialogue.resource.blocked")}</p>
      )}
      {renewed && p && <p>{t(`dialogue.resource.switch_${p.switch}`)}</p>}
      {p && paid && (
        <p id={price}>
          {p.total_cost != null
            ? t("dialogue.resource.pay", { cost: usd(p.total_cost, i18n.language) })
            : p.cost != null
              ? t("dialogue.resource.pay_step", { cost: usd(p.cost, i18n.language) })
              : t("dialogue.resource.pay_unknown")}
        </p>
      )}
      <Acts>
        <Button {...outlined} onPress={() => send("cancel")}>
          {t("dialogue.resource.cancel")}
        </Button>
        {((signIn && !connected) || noModel) && (
          <Button
            {...outlined}
            onPress={() => {
              if (decide.isPending) return;
              // the question becomes a wait with a time, also when its tries were over
              if (signIn && !waiting) decide.mutate({ action: "wait", version: job.version });
              settingsWindow.open("keeper");
            }}
          >
            {t("dialogue.resource.sign_in")}
          </Button>
        )}
        {canResume && (
          <Button {...outlined} onPress={() => send("resume")}>
            {t(paid ? "chat.retry_send" : "dialogue.resource.resume")}
          </Button>
        )}
        {paid && (
          <Button {...outlined} aria-describedby={price} onPress={() => send("confirm")}>
            {t("dialogue.resource.resume")}
          </Button>
        )}
      </Acts>
      {/* an answer refused for an older version of the job says nothing once the job has moved on */}
      {decide.error && decide.variables?.version === job.version && (
        <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>
      )}
    </fieldset>
  );
}
