import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";
import { dayText, usd } from "../../ui/format";
import { settingsWindow } from "../settings/store";
import { Acts } from "./Card";
import "./file-i18n/FileTexts";
import "./ResourceDecision.css";
import { asks, type DialogueJob, waitKind, when } from "./jobState";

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

/** One sentence per job — what it waits for — and the answers: the free one first, then going on for money with its
 *  price in the button, then the stop. `title` names the job when several are listed together. `after` says where
 *  the focus goes when an answer from the keyboard takes the block away (the report's line, the next job in
 *  Settings). `resume`: the wait can be tried again at once, for free (a check of the base waits for days). */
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
  if (!asks(job)) return null;
  const p = job.proposal;
  const waiting = p?.waiting && job.state === "waiting_budget" ? p.waiting : null;
  const held = p ? null : (job.held ?? null);
  const records = ["selection_changed", "graph_changed", "finding_unavailable", "input_changed", "replan_limit"];
  const canResume =
    held && held !== "connection_required" && (job.state === "paused" || job.state === "waiting_budget");
  const interrupted = p ? [] : job.steps.filter((step) => step.reason === "unconfirmed_dispatch");
  const refused = job.steps.filter((step) => step.reason && step.reason === p?.switch).at(-1);
  const program = PROGRAMS[refused?.connection.client ?? ""] ?? t("dialogue.resource.programs");
  const signIn = p?.switch === "provider_refused" && waiting !== "retry" && !p.late;
  const noModel =
    held === "connection_required" || (!p && !held && !interrupted.length && job.state === "waiting_user");
  const said = () => {
    if (!p) return null;
    if (waiting && p.late)
      return p.retry
        ? t("dialogue.resource.switch_late", { date: dayText(p.retry * 1000, i18n.language) })
        : t("dialogue.resource.switch_late_unknown");
    if (!waiting || signIn) return t(`dialogue.resource.switch_${p.switch}`, { program });
    const clock = Math.max(now, Date.now());
    if (!p.retry || p.retry * 1000 <= clock) return t("dialogue.resource.waiting_soon");
    // a passing failure is tried again by itself, whatever stood in the way
    return t(`dialogue.resource.${waiting === "retry" ? "waiting_client" : waitKind(p.switch)}`, {
      when: when(t, i18n.language, p.retry, clock),
      program,
    });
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
  // only a key is left (independent review), or nothing to wait for (key_changed)
  const free = !!p && !waiting && p.switch !== "independent_review" && p.switch !== "key_changed";
  // the key is offered while it can still change something: a wait does not offer it again once it was chosen
  const paid = !waiting || ((p?.clients ?? []).length > 0 && job.switch !== "paid");
  return (
    <fieldset ref={box} className="resource-decision" aria-label={title ?? t("dialogue.resource.question")}>
      {title && <p className="resource-decision__job">{title}</p>}
      {p ? (
        <p>{said()}</p>
      ) : held === "file_input_limit" ? (
        <p>{t("chat.file.file_input_limit")}</p>
      ) : held ? (
        <p>
          {t(
            noModel
              ? "dialogue.resource.blocked"
              : records.includes(held)
                ? "dialogue.resource.records"
                : "dialogue.resource.switch_key_changed",
          )}
        </p>
      ) : job.state === "queued" ? (
        <p>{t("dialogue.no_session")}</p>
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
      <Acts>
        {signIn && (
          <Button
            size="sm"
            onPress={() => {
              // the job waits meanwhile and asks nothing more; once signed in, «Продолжить» tries it at once
              if (free && !decide.isPending) decide.mutate({ action: "wait", version: job.version });
              settingsWindow.open("keeper");
            }}
          >
            {t("dialogue.resource.sign_in")}
          </Button>
        )}
        {noModel && (
          <Button size="sm" onPress={() => settingsWindow.open("keeper")}>
            {t("dialogue.resource.connect")}
          </Button>
        )}
        {free && !signIn && (
          <Button size="sm" aria-disabled={busy} onPress={() => send("wait")}>
            {t("dialogue.resource.switch_wait")}
          </Button>
        )}
        {waiting && (resume || signIn) && (
          <Button size="sm" variant="outline" aria-disabled={busy} onPress={() => send("resume")}>
            {t("dialogue.revision_resume")}
          </Button>
        )}
        {p && paid && (
          <Button size="sm" variant="outline" aria-disabled={busy} onPress={() => send("confirm")}>
            {p.total_cost != null
              ? t("dialogue.resource.pay", { cost: usd(p.total_cost, i18n.language) })
              : p.cost != null
                ? t("dialogue.resource.pay_step", { cost: usd(p.cost, i18n.language) })
                : t("dialogue.resource.pay_unknown")}
          </Button>
        )}
        <Button size="sm" variant="ghost" aria-disabled={busy} onPress={() => send("cancel")}>
          {t("dialogue.resource.cancel")}
        </Button>
        {canResume && (
          <Button size="sm" variant="outline" aria-disabled={busy} onPress={() => send("resume")}>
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
