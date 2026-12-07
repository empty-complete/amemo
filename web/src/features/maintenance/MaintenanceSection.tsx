// «Настройки → Фоновое связывание»: что делает фоновый обход, в каком он состоянии, чем кончился последний проход,
// чего ждут предложения и кто их независимо проверяет. Владелец (человек с правом записи) включает, ставит на паузу,
// продолжает и запускает проход; остальные видят то же состояние без кнопок. Решения принимает служба.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { q } from "../../api/queries";
import { formatDate } from "../../ui/format";
import { RelativeTime } from "../../ui/RelativeTime";
import {
  type MaintenanceExecutor,
  type MaintenanceRun,
  type MaintenanceStatus,
  reasonBase,
  useMaintenance,
  useMaintenanceActions,
} from "./api";
import "./maintenance.css";

/** Подпись причины на языке интерфейса; кода нет в словаре — английская подпись службы или сам код. */
function useReason() {
  const { t } = useTranslation();
  return (code: string, fallback?: string | null) =>
    t(`maintenance.reason.${reasonBase(code)}`, { defaultValue: fallback || code });
}

function Executor({ kind, ex }: { kind: "linker" | "reviewer"; ex?: MaintenanceExecutor }) {
  const { t } = useTranslation();
  const reason = useReason();
  return (
    <div className="mnt__ex" data-available={ex ? String(ex.available) : "unknown"}>
      <dt>{t(`maintenance.role.${kind}`)}</dt>
      <dd>
        {ex?.client ? (
          <>
            <span className="mnt__model">
              {ex.client} · <code>{ex.model}</code>
            </span>
            <small className="muted">
              {t(`maintenance.source.${ex.source}`, { defaultValue: ex.source })}
            </small>
            {!ex.available && (
              <small className="mnt__bad">
                {t("maintenance.unavailable")}: {reason(ex.reason ?? "", ex.reason)}
              </small>
            )}
          </>
        ) : (
          <span className="muted">{t("maintenance.not_configured")}</span>
        )}
      </dd>
    </div>
  );
}

/** Независимая проверка: публикуются ли связи сейчас, а если нет — почему и что делать. */
function Review({ s }: { s: MaintenanceStatus }) {
  const { t } = useTranslation();
  const reason = useReason();
  const pub = s.publication;
  return (
    <div className="mnt__review" data-ok={String(pub.enabled)}>
      <p className="mnt__review-head">
        {pub.enabled ? t("maintenance.review_on") : t("maintenance.review_off")}
      </p>
      {!pub.enabled && pub.reason && <p className="mnt__why">{reason(pub.reason, pub.label)}</p>}
      <dl className="mnt__exs">
        <Executor kind="linker" ex={s.executors.linker} />
        <Executor kind="reviewer" ex={s.executors.reviewer} />
      </dl>
    </div>
  );
}

/** Чего ждут предложения: по причинам, простыми словами. Владельцу ничего делать не нужно. */
function Waiting({ pending }: { pending: Record<string, number> }) {
  const { t } = useTranslation();
  const reason = useReason();
  const rows = Object.entries(pending).filter(([, n]) => n > 0);
  if (!rows.length) return <p className="muted">{t("maintenance.waiting_none")}</p>;
  const total = rows.reduce((a, [, n]) => a + n, 0);
  return (
    <div className="mnt__wait">
      <p>{t("maintenance.waiting", { count: total })}</p>
      <ul>
        {rows.map(([code, n]) => (
          <li key={code}>
            <span className="mnt__n">{n}</span>{" "}
            {code === "none" ? t("maintenance.waiting_review") : reason(code)}
          </li>
        ))}
      </ul>
      <p className="muted">{t("maintenance.waiting_hint")}</p>
    </div>
  );
}

function LastPass({ s }: { s: MaintenanceStatus }) {
  const { t } = useTranslation();
  const reason = useReason();
  const last = s.last_run;
  if (!last) return <p className="muted">{t("maintenance.never")}</p>;
  const at = last.finished_at ?? last.started_at;
  return (
    <div className="mnt__last" data-result={last.result}>
      <p>
        <span className="mnt__result">
          {t(`maintenance.result.${last.result}`, { defaultValue: last.label || last.result })}
        </span>
        {at && (
          <>
            {" · "}
            <RelativeTime at={at} />
          </>
        )}
      </p>
      {last.reasons.length > 0 && (
        <ul className="mnt__reasons">
          {last.reasons.map((r, i) => (
            <li key={r}>{reason(r, last.reason_labels[i])}</li>
          ))}
        </ul>
      )}
      {s.last_success && s.last_success !== at && (
        <p className="muted">
          {t("maintenance.last_success")} <RelativeTime at={s.last_success} />
        </p>
      )}
    </div>
  );
}

function Runs({ runs }: { runs: MaintenanceRun[] }) {
  const { t, i18n } = useTranslation();
  const reason = useReason();
  if (!runs.length) return null;
  return (
    <details className="mnt__runs">
      <summary>{t("maintenance.runs", { count: runs.length })}</summary>
      <ul>
        {runs.map((r) => (
          <li key={r.id} data-state={r.state}>
            <span className="mnt__run-head">
              {t(`maintenance.role.${r.role}`, { defaultValue: r.role })} ·{" "}
              {t(`maintenance.run_state.${r.state}`, { defaultValue: r.label || r.state })}
            </span>
            <span className="muted">
              {r.client} · <code>{r.observed_model ?? r.requested_model ?? "?"}</code> ·{" "}
              {t(`maintenance.model_source.${r.model_source}`, { defaultValue: r.model_source })}
            </span>
            {r.reason && <span className="mnt__bad">{reason(r.reason)}</span>}
            {r.started_at && (
              <time className="muted" dateTime={r.started_at}>
                {formatDate(r.started_at, i18n.language, true)}
              </time>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Кнопки владельца: включить или выключить, пауза или продолжение, проход сейчас. */
function Controls({ s, isOwner }: { s: MaintenanceStatus; isOwner: boolean }) {
  const { t } = useTranslation();
  const act = useMaintenanceActions();
  const busy = act.change.isPending || act.run.isPending;
  const err = act.change.error ?? act.run.error;
  return (
    <>
      {isOwner && (
        <label className="mnt__clarity">
          <input
            type="checkbox"
            checked={s.allow_clarity ?? false}
            disabled={busy}
            onChange={(e) => act.change.mutate({ allow_clarity: e.target.checked })}
          />
          <span>
            {t("maintenance.clarity_toggle")}
            <small className="muted">{t("maintenance.clarity_hint")}</small>
          </span>
        </label>
      )}
      <div className="mnt__ctl">
        {!s.enabled ? (
          <Button
            className="pillbtn"
            isPending={act.change.isPending}
            onPress={() => act.change.mutate({ enabled: true })}
          >
            {t("maintenance.enable")}
          </Button>
        ) : (
          <>
            {s.paused ? (
              <Button
                className="pillbtn"
                isDisabled={busy}
                onPress={() => act.change.mutate({ paused: false })}
              >
                {t("maintenance.resume")}
              </Button>
            ) : (
              <Button variant="outline" isDisabled={busy} onPress={() => act.change.mutate({ paused: true })}>
                {t("maintenance.pause")}
              </Button>
            )}
            {s.schedule.error && (
              <Button
                variant="outline"
                isDisabled={busy}
                isPending={act.change.isPending}
                onPress={() => act.change.mutate({ enabled: true })}
              >
                {t("maintenance.schedule_retry")}
              </Button>
            )}
            <Button
              variant="outline"
              isDisabled={busy || s.state === "running" || s.paused}
              isPending={act.run.isPending}
              onPress={() => act.run.mutate()}
            >
              {t("maintenance.run_now")}
            </Button>
            <Button variant="ghost" isDisabled={busy} onPress={() => act.change.mutate({ enabled: false })}>
              {t("maintenance.disable")}
            </Button>
          </>
        )}
      </div>
      {act.run.isSuccess && !err && (
        <p className="muted" role="status">
          {t("maintenance.run_started")}
        </p>
      )}
      {err && (
        <div className="fielderr" role="alert">
          <p>{err instanceof ApiError && err.status ? problemText(err) : t("region.offline")}</p>
        </div>
      )}
    </>
  );
}

const spec = (ex?: MaintenanceExecutor) => (ex?.client ? `${ex.client}:${ex.model}` : "");

/** Выбор исполнителей — второстепенно, в раскрывающемся блоке: «клиент:точная-модель»; пусто — по умолчанию.
 * Открыт сам, когда независимая проверка сейчас невозможна: владельцу нужно место, чтобы это исправить. */
function Executors({ s }: { s: MaintenanceStatus }) {
  const { t } = useTranslation();
  const act = useMaintenanceActions();
  const [linker, setLinker] = useState(spec(s.executors.linker));
  const [reviewer, setReviewer] = useState(spec(s.executors.reviewer));
  const envLocked = s.executors.linker?.source === "env" || s.executors.reviewer?.source === "env";
  const save = (e: FormEvent) => {
    e.preventDefault();
    act.change.mutate({ linker: linker.trim() || null, reviewer: reviewer.trim() || null });
  };
  return (
    <details className="mnt__choose" open={!s.publication.enabled}>
      <summary>{t("maintenance.choose")}</summary>
      <form className="mnt__form" onSubmit={save}>
        <p className="muted">{t("maintenance.choose_hint")}</p>
        <label>
          {t("maintenance.role.linker")}
          <input
            className="fld"
            value={linker}
            spellCheck={false}
            placeholder="claude-code:claude-opus-5-5"
            onChange={(e) => setLinker(e.target.value)}
          />
        </label>
        <label>
          {t("maintenance.role.reviewer")}
          <input
            className="fld"
            value={reviewer}
            spellCheck={false}
            placeholder="claude-code:claude-sonnet-5-5"
            onChange={(e) => setReviewer(e.target.value)}
          />
        </label>
        {envLocked && <p className="muted">{t("maintenance.env_locked")}</p>}
        <div className="mnt__ctl">
          <Button type="submit" variant="outline" isPending={act.change.isPending}>
            {t("maintenance.save_executors")}
          </Button>
          <Button
            variant="ghost"
            isDisabled={act.change.isPending}
            onPress={() => {
              setLinker("");
              setReviewer("");
              act.change.mutate({ linker: null, reviewer: null });
            }}
          >
            {t("maintenance.default_executors")}
          </Button>
        </div>
        {act.change.isSuccess && (
          <p className="muted" role="status">
            {t("maintenance.saved")}
          </p>
        )}
        {act.change.error && (
          <div className="fielderr" role="alert">
            <p>
              {act.change.error instanceof ApiError && act.change.error.status
                ? problemText(act.change.error)
                : t("region.offline")}
            </p>
          </div>
        )}
      </form>
    </details>
  );
}

/** embedded — внутри группы настроек с тем же заголовком: свой заголовок только для чтения с экрана. */
export function MaintenanceSection({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation();
  const m = useMaintenance();
  const session = useQuery(q.session());
  const s = m.data;
  // кнопки — только человеку с правом записи; служба всё равно проверит это сама
  const owner = !!session.data && session.data.can_write && session.data.agent.startsWith("person:");
  return (
    <section className="mnt" aria-labelledby="mnt-title">
      <h2 id="mnt-title" className={embedded ? "sr-only" : undefined}>
        {t("maintenance.title")}
      </h2>
      <p className="mnt__lead">{t("maintenance.lead")}</p>
      {m.isPending ? (
        <p className="muted">{t("region.loading")}</p>
      ) : m.isError || !s ? (
        <div className="fielderr" role="alert">
          <p>
            {m.error instanceof ApiError && m.error.status === 404
              ? t("maintenance.absent")
              : m.error instanceof ApiError && m.error.status
                ? problemText(m.error)
                : t("region.offline")}
          </p>
          <Button variant="outline" size="sm" onPress={() => m.refetch()}>
            {t("region.retry")}
          </Button>
        </div>
      ) : (
        <>
          <p className="mnt__state" role="status" data-state={s.state}>
            <span className="mnt__dot" aria-hidden="true" />
            {t(`maintenance.state.${s.state}`)}
          </p>
          <p className="muted mnt__explain">{t(`maintenance.state_hint.${s.state}`)}</p>
          <h3>{t("maintenance.h_last")}</h3>
          <LastPass s={s} />
          <h3>{t("maintenance.h_review")}</h3>
          <Review s={s} />
          <h3>{t("maintenance.h_waiting")}</h3>
          <Waiting pending={s.pending} />
          <h3>{t("maintenance.h_schedule")}</h3>
          <p className={s.schedule.installed ? "" : "muted"}>
            {s.schedule.installed
              ? t("maintenance.schedule_on", { platform: s.schedule.platform ?? "" })
              : s.enabled
                ? t("maintenance.schedule_missing")
                : t("maintenance.schedule_off")}
          </p>
          {s.schedule.error && (
            <div className="fielderr mnt__schedule-err" role="alert">
              <p>{t("maintenance.schedule_error")}</p>
              <p className="mnt__err-detail">
                <code>{s.schedule.error}</code>
              </p>
            </div>
          )}
          {owner ? (
            <>
              <Controls s={s} isOwner={session.data?.owner === true} />
              {session.data?.owner === true && <Executors s={s} />}
            </>
          ) : (
            <p className="muted mnt__ro">{t("maintenance.read_only")}</p>
          )}
          <Runs runs={s.runs} />
          {s.unsupported_executors.length > 0 && (
            <details className="mnt__unsupported">
              <summary>{t("maintenance.unsupported")}</summary>
              <ul>
                {s.unsupported_executors.map((u) => (
                  <li key={u.client}>
                    <strong>{u.client}</strong> —{" "}
                    {t(`maintenance.unsupported_why.${u.client}`, { defaultValue: u.reason })}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
