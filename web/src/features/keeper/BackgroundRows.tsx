// Фоновая работа Хранителя: включение, пауза, исправление опечаток, состояние, расписание и журнал запусков.
// Менять может человек с правом записи; исправление опечаток — только владелец. Решения принимает служба.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { q } from "../../api/queries";
import { Cure } from "../../ui/Cure";
import { Fold } from "../../ui/Fold";
import { formatDate } from "../../ui/format";
import { RelativeTime } from "../../ui/RelativeTime";
import { type MaintenanceRun, reasonBase, useMaintenance, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";
import { intoView } from "../settings/turn";
import { CatalystMemory } from "./CatalystMemory";

function Runs({ runs }: { runs: MaintenanceRun[] }) {
  const { t, i18n } = useTranslation();
  if (!runs.length) return null;
  return (
    <Fold className="keeper-set__runs" level={4} summary={t("keeper.log")}>
      <ul>
        {runs.map((r) => (
          <li key={r.id} data-state={r.state}>
            <span>
              {t(`keeper.role.${r.role}`)}
              {r.role === "verifier" && r.seen ? ` · ${t("keeper.seen", { n: r.seen })}` : ""} ·{" "}
              {t(`maintenance.run_state.${r.state}`, { defaultValue: r.state })}
            </span>
            <span className="muted">
              {r.flags?.includes("empty") ? (
                t("keeper.run_empty")
              ) : (
                <>
                  <code>{r.observed_model ?? r.requested_model ?? "?"}</code> ·{" "}
                  {t(`maintenance.model_source.${r.model_source}`, { defaultValue: r.model_source })}
                </>
              )}
            </span>
            {r.reason && (
              <span>{t(`maintenance.reason.${reasonBase(r.reason)}`, { defaultValue: r.reason })}</span>
            )}
            {r.started_at && (
              <time className="muted" dateTime={r.started_at}>
                {formatDate(r.started_at, i18n.language, true)}
              </time>
            )}
          </li>
        ))}
      </ul>
    </Fold>
  );
}

export function BackgroundRows({ shown }: { shown?: boolean } = {}) {
  const { t } = useTranslation();
  const m = useMaintenance();
  const act = useMaintenanceActions();
  const session = useQuery(q.session());
  const s = m.data;
  const writer = !!session.data && session.data.can_write && session.data.agent.startsWith("person:");
  const owner = session.data?.owner === true;
  const busy = act.change.isPending || act.pause.isPending || act.run.isPending;
  const reason = (code: string) => t(`maintenance.reason.${reasonBase(code)}`, { defaultValue: code });
  const failed = act.change.error ?? act.pause.error ?? act.run.error;
  if (m.isPending) return <p className="muted">{t("region.loading")}</p>;
  if (m.isError || !s) {
    const why = m.error instanceof ApiError && m.error.status ? problemText(m.error) : t("region.offline");
    return (
      <div className="fielderr" role="alert">
        <p>{why}</p>
        <Cure text={why} retry={() => void m.refetch()} variant="outline" />
      </div>
    );
  }
  const last = s.last_run;
  const at = last?.finished_at ?? last?.started_at;
  const waiting = Object.values(s.pending).reduce((a, n) => a + n, 0);
  return (
    <>
      <section className="kcard" aria-labelledby="keeper-memory">
        <h3 id="keeper-memory" className="settings__sub">
          {t("keeper.h_memory")}
        </h3>
        <Row label={t("keeper.writes")} info={t("keeper.writes_info")}>
          <Switch
            label={t("keeper.writes")}
            checked={s.keeper_writes ?? true}
            disabled={!owner || busy}
            onChange={(v) => act.change.mutate({ keeper_writes: v })}
          />
        </Row>
        <Row label={t("keeper.verifies")} info={t("keeper.verifies_info")}>
          <Switch
            label={t("keeper.verifies")}
            checked={s.catalyst_verifies ?? false}
            disabled={!owner || busy}
            onChange={(v) => act.change.mutate({ catalyst_verifies: v })}
          />
        </Row>
        {s.verification && s.verification.open_semantic > 0 && (
          <Row label={t("keeper.queue")}>
            <span>
              {t("keeper.queue_state", {
                n: s.verification.open_semantic,
                budget: s.verification.budget,
              })}
            </span>
          </Row>
        )}
        {owner && <CatalystMemory />}
      </section>
      <section className="kcard" aria-labelledby="keeper-background">
        <h3 id="keeper-background" className="settings__sub" ref={shown ? intoView : undefined}>
          {t("keeper.h_background")}
        </h3>
        {/* the card's status line: the state, and why publication is off */}
        <p className="kprov__note">
          {!s.paused && (
            <span role="status" data-state={s.state}>
              {t(`keeper.state.${s.state}`)}
            </span>
          )}
          {!s.publication.enabled && s.publication.reason && (
            <span>{`${s.paused ? "" : " · "}${reason(s.publication.reason)}`}</span>
          )}
        </p>
        <Row label={t("keeper.on")} info={t("keeper.background_info")}>
          <Switch
            label={t("keeper.background")}
            checked={s.enabled}
            disabled={!writer || busy}
            onChange={(v) => act.change.mutate({ enabled: v })}
          />
        </Row>
        {/* дубликаты: явные пары Каталист объединяет сам, пока человек это не выключил */}
        <Row label={t("keeper.merges")} info={t("keeper.merges_info")}>
          <Switch
            label={t("keeper.merges")}
            checked={s.auto_merge ?? false}
            disabled={!owner || busy}
            onChange={(v) => act.change.mutate({ auto_merge: v })}
          />
        </Row>
        <Row label={t("keeper.schedule")}>
          <span>{s.enabled ? t("keeper.schedule_app") : t("keeper.schedule_off")}</span>
          {s.schedule.error && writer && (
            <Button
              variant="outline"
              size="sm"
              isDisabled={busy}
              onPress={() => act.change.mutate({ enabled: s.enabled })}
            >
              {t("keeper.schedule_retry")}
            </Button>
          )}
        </Row>
        {s.schedule.error && (
          <div className="fielderr" role="alert">
            <p>{t("keeper.schedule_error")}</p>
            <p className="keeper-set__detail">
              <code>{s.schedule.error}</code>
            </p>
          </div>
        )}
        <Row
          label={t("keeper.last")}
          hint={!s.paused && last?.reasons.length ? last.reasons.map(reason).join(" ") : undefined}
        >
          {s.paused ? (
            <span role="status">{t("keeper.state.paused")}</span>
          ) : last ? (
            <span>
              {t(`maintenance.result.${last.result}`, { defaultValue: last.label || last.result })}
              {at && (
                <>
                  {" · "}
                  <RelativeTime at={at} />
                </>
              )}
            </span>
          ) : (
            <span className="muted">{t("keeper.never")}</span>
          )}
          {writer && (
            <Button
              variant="outline"
              size="sm"
              isDisabled={busy || s.state === "running"}
              isPending={act.run.isPending}
              onPress={() => act.run.mutate()}
            >
              {t("keeper.run_now")}
            </Button>
          )}
        </Row>
        <Row label={t("keeper.pause")}>
          <Switch
            label={t("keeper.pause")}
            checked={s.paused}
            disabled={!writer || busy || (!s.enabled && !s.paused)}
            onChange={(v) => (v ? act.pause.mutate() : act.change.mutate({ paused: false }))}
          />
        </Row>
        <Row label={t("keeper.clarity")} info={t("keeper.clarity_info")}>
          <Switch
            label={t("keeper.clarity")}
            checked={s.allow_clarity ?? false}
            disabled={!owner || busy}
            onChange={(v) => act.change.mutate({ allow_clarity: v })}
          />
        </Row>
        {s.executors.linker.available && (
          <Row label={t("keeper.tidies")} info={t("keeper.tidies_info")}>
            <Switch
              label={t("keeper.tidies")}
              checked={s.tidies ?? false}
              disabled={!owner || busy}
              onChange={(v) => act.change.mutate({ tidies: v })}
            />
          </Row>
        )}
        {waiting > 0 && (
          <Row label={t("keeper.waiting")}>
            <span>{waiting}</span>
          </Row>
        )}
        {act.run.isSuccess && !s.paused && !failed && (
          <p className="muted" role="status">
            {t("keeper.run_started")}
          </p>
        )}
        {failed && (
          <div className="fielderr" role="alert">
            <p>{failed instanceof ApiError && failed.status ? problemText(failed) : t("region.offline")}</p>
          </div>
        )}
        {!writer && <p className="muted">{t("keeper.read_only")}</p>}
        <Runs runs={s.runs} />
      </section>
    </>
  );
}
