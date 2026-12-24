import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";
import { usd } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import "./ResourceDecision.css";
import "./dialogue-i18n/CatalystTexts";
import { waitKind, when } from "./jobState";

type Job = components["schemas"]["CatalystJob"];
type Action = "confirm" | "wait" | "cancel";

/** A step by its role's name (or the team's own label), never its code. */
export function stepName(
  t: (key: string, o?: Record<string, unknown>) => string,
  s: { role: string; label?: string },
) {
  return s.label && s.label !== s.role
    ? s.label
    : t(`search.writerRole.${s.role}`, { defaultValue: s.role });
}

/** The focus moves only when it was not taken elsewhere: still in the answered block, or lost to the page body. */
function lost(box: Element | null) {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    !active.isConnected ||
    !!box?.contains(active)
  );
}

function focusOn(target: Element | null | undefined) {
  if (!(target instanceof HTMLElement)) return;
  if (!target.matches("button, a, input, select, textarea, [tabindex]"))
    target.tabIndex = -1;
  target.focus();
}

/** One question per job: continue on the paid key or wait for the subscription; and the wait itself, with the time
 *  of the next try. The free answer and the paid one are separate buttons, apart from each other. `title` names the
 *  job when several are listed together (Settings). `after` says where the focus goes when an answer from the
 *  keyboard takes the block away (the report's state line, the next job in Settings). */
const TERMINAL = ["completed", "partial", "failed", "cancelled"];

export function ResourceDecision({
  job,
  refresh,
  title,
  after,
}: {
  job: Job;
  refresh: () => void;
  title?: string;
  after?: () => Element | null;
}) {
  const { t, i18n } = useTranslation();
  const [keys] = useState(() => new Map<string, string>());
  const client = useQueryClient();
  const decide = useMutation({
    mutationFn: async ({ action }: { action: Action; version: number }) => {
      const offer = job.proposal;
      if (!offer && action !== "cancel") return;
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
  // «вот-вот» once the time has passed)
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
  const answered = useRef<{ version: number; around: Element | null } | null>(
    null,
  );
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
  const waiting =
    job.state === "waiting_budget" && p?.waiting ? p.waiting : null;
  // a job the service holds (its inputs or connections changed) can always be stopped
  const held = !p && !TERMINAL.includes(job.state) ? (job.held ?? null) : null;
  // a queued job without the desktop app's session waits for the app: it says so, and it can be stopped
  const asleep = job.state === "queued" && job.session === false;
  if (job.state !== "waiting_user" && !waiting && !held && !asleep) return null;
  const interrupted = job.steps.filter(
    (step) => step.reason === "unconfirmed_dispatch",
  );
  // the key is offered while it can still change something: not after the person already chose it for this job
  const paid = (p?.clients ?? []).length > 0 && job.switch !== "paid";
  const actions: Action[] = !p
    ? ["cancel"]
    : waiting
      ? paid
        ? ["confirm", "cancel"]
        : ["cancel"]
      : // only a key is left (independent review), or nothing to wait for (key_changed)
        p.switch === "independent_review" || p.switch === "key_changed"
        ? ["confirm", "cancel"]
        : ["wait", "confirm", "cancel"];
  const names = (p?.clients ?? [])
    .map((c) => t(`dialogue.resource.via_${c}`, { defaultValue: c }))
    .join(", ");
  const soon = !p?.retry || p.retry * 1000 <= Math.max(now, Date.now());
  const at =
    p?.retry && !soon
      ? when(t, i18n.language, p.retry, Math.max(now, Date.now()))
      : "";
  // the wait says what it waits for: a sign-in, a client that does not answer, amemo's runs or the subscription
  const kind = {
    waiting_signin: "signin",
    waiting_client: "client",
    waiting_runs: "runs",
    waiting_subscription: "waiting",
  }[waitKind(p?.switch)];
  const waitText = (soonKey: string, laterKey: string) =>
    t(`dialogue.resource.switch_${soon ? soonKey : laterKey}`, { when: at });
  const heading = !waiting
    ? null
    : p?.late
      ? p.retry
        ? t("dialogue.resource.switch_late", {
            date: new Date(p.retry * 1000).toLocaleDateString(i18n.language, {
              day: "numeric",
              month: "long",
            }),
          })
        : t("dialogue.resource.switch_late_unknown")
      : waiting === "retry"
        ? waitText("retry_soon", "retry")
        : kind === "waiting"
          ? waitText("waiting_soon", "waiting")
          : waitText(`${kind}_soon`, `${kind}_waiting`);
  const name = title ?? t("dialogue.resource.question");
  return (
    <fieldset ref={box} className="resource-decision" aria-label={name}>
      {title && <p className="resource-decision__job">{title}</p>}
      {heading ? (
        <p>{heading}</p>
      ) : p ? (
        <p>{t(`dialogue.resource.switch_${p.switch}`, { clients: names })}</p>
      ) : asleep && !held ? (
        <p>{t("dialogue.no_session")}</p>
      ) : interrupted.length ? (
        interrupted.map((step) => (
          <p key={step.attempt_id}>
            {t("dialogue.resource.interrupted", {
              step: stepName(t, step),
              model: step.connection.model ?? step.connection.client,
            })}
          </p>
        ))
      ) : (
        <p>
          {held === "connection_required"
            ? t("dialogue.codes.connection_required")
            : t(held ? "dialogue.resource.held" : "dialogue.resource.blocked")}
        </p>
      )}
      {p && paid && (
        <p className="muted">
          {p.cost == null
            ? t("dialogue.resource.switch_detail_unknown", { clients: names })
            : t("dialogue.resource.switch_detail", {
                clients: names,
                cost: usd(p.cost, i18n.language),
              })}
        </p>
      )}
      {/* the answers in one row: the free one first, the paid one apart, stopping as an icon at the end */}
      <div className="resource-decision__acts">
        {actions.map((action) => {
          const press = () => {
            // repeated presses while the answer is sent are ignored; the button keeps the focus
            if (decide.isPending) return;
            answered.current = {
              version: job.version,
              around:
                box.current?.closest("section, article, li") ??
                box.current?.parentElement ??
                null,
            };
            decide.mutate({ action, version: job.version });
          };
          const label = t(
            p && action !== "cancel"
              ? `dialogue.resource.switch_${action}`
              : "dialogue.resource.cancel",
          );
          if (action === "cancel" && actions.length > 1)
            return (
              <IconButton
                key={action}
                icon="cross"
                label={label}
                className="resource-decision__stop"
                aria-disabled={decide.isPending || undefined}
                onPress={press}
              />
            );
          return (
            <Button
              key={action}
              size="sm"
              variant={
                action === "wait"
                  ? "secondary"
                  : action === "confirm"
                    ? "outline"
                    : "ghost"
              }
              aria-disabled={decide.isPending || undefined}
              onPress={press}
            >
              {action === "wait" && <Icon name="clock" />}
              {label}
            </Button>
          );
        })}
      </div>
      {/* an answer refused for an older version of the job says nothing once the job has moved on */}
      {decide.error && decide.variables?.version === job.version && (
        <p role="alert">{errorText(decide.error, t("chat.offline"))}</p>
      )}
    </fieldset>
  );
}
