import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, problemTitle } from "../../api/errors";
import { q } from "../../api/queries";
import { desktop, updateNow } from "../../ui/desktop";
import { RelativeTime } from "../../ui/RelativeTime";
import { Row, Switch } from "../settings/Row";
import { canInstall, readMessage, useUpdateActions, useUpdates } from "./updates";
import "./updates.css";

function ServiceDetails({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <dl className="upd__details">
      <dt>{t("updates.details")}</dt>
      <dd>{message}</dd>
    </dl>
  );
}

/** «Настройки → Версия и обновления»: текущая версия, итог проверки, доступная версия, переключатель. */
export function UpdatesSection() {
  const { t } = useTranslation();
  const u = useUpdates();
  const session = useQuery(q.session());
  const act = useUpdateActions();
  // the Windows app updates itself: «Обновить» asks it to check and install now, whatever its tray switch says
  const app = !!desktop();
  const qc = useQueryClient();
  const appUpdate = useMutation({
    mutationFn: updateNow,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["updates"] }),
  });
  const s = u.data;
  if (!s) return null; // служба без /updates: версия — в строке «Версия amemo» ниже
  const write = session.data?.can_write !== false;
  const busy = s.state === "checking" || s.state === "installing" || s.state === "restarting";
  const err = act.toggle.error ?? act.check.error ?? act.install.error ?? act.retry.error;
  const msg = readMessage(s.message);
  const rolled = s.rolled_back;
  // the app itself is of this version already: only «Попробовать снова» below repeats the step that failed
  const stuck = rolled?.by === "app" && rolled.version === s.latest?.version;
  const releaseLabel =
    s.latest &&
    t(s.state === "available" ? "updates.available" : "updates.release", {
      v: s.latest.version,
    });
  return (
    <section className="upd" aria-labelledby="upd-title">
      <h3 id="upd-title" className="settings__sub">
        {t("updates.title")}
      </h3>
      <p className="upd__now">
        <span className="upd__ver">amemo {s.current}</span>
        {s.channel === "pre" && <span className="muted"> · {t("updates.pre")}</span>}
      </p>
      <p className="muted upd__checked">
        {s.checked_at ? (
          <>
            {t("updates.checked")} <RelativeTime at={s.checked_at} />
          </>
        ) : (
          t("updates.never")
        )}
      </p>
      {s.latest && (
        <div className="upd__avail" data-state={s.state}>
          <p>
            {s.latest.url ? (
              <a href={s.latest.url} target="_blank" rel="noopener noreferrer">
                {releaseLabel}
              </a>
            ) : (
              releaseLabel
            )}
          </p>
          {app && !stuck && s.state === "available" && write && (
            <Button
              className="pillbtn"
              isPending={appUpdate.isPending}
              isDisabled={appUpdate.isSuccess && !!appUpdate.data}
              onPress={() => appUpdate.mutate()}
            >
              {t("updates.install")}
            </Button>
          )}
          {!app && canInstall(s) && s.state === "available" && write && (
            <Button
              className="pillbtn"
              isPending={act.install.isPending}
              onPress={() => act.install.mutate()}
            >
              {t("updates.install")}
            </Button>
          )}
        </div>
      )}
      {/* «idle» says nothing the lines below do not: «Обновлений нет», the time of the check */}
      {s.state !== "available" && s.state !== "idle" && (
        <p className="upd__msg" role="status" data-state={s.state}>
          {t(`updates.state_${s.state}`)}
        </p>
      )}
      {rolled && (
        <div className="upd__rolled" role="alert">
          <p>{t("updates.rolled_back", { v: rolled.version, reason: rolled.reason })}</p>
          {write && (
            <>
              {rolled.by === "app" && <p className="muted">{t("updates.retry_app")}</p>}
              <Button
                variant="outline"
                isDisabled={busy}
                isPending={act.retry.isPending}
                onPress={() => act.retry.mutate()}
              >
                {t("updates.retry")}
              </Button>
            </>
          )}
        </div>
      )}
      {appUpdate.isSuccess && (
        <p className="muted" role="status">
          {appUpdate.data ? t("updates.app_restarting") : t("updates.msg.none")}
        </p>
      )}
      {appUpdate.isError && (
        <p className="fielderr" role="alert">
          {t("updates.app_failed", { reason: String(appUpdate.error) })}
        </p>
      )}
      {msg.known.map((m) => (
        <p key={m.key} className="muted">
          {t(m.key, { v: m.v })}
        </p>
      ))}
      {/* откат службы: её сообщение «Update to X failed» — та же причина, что в блоке выше */}
      {/* the Windows app (auto_locked) updates itself: the service's English advice about the install method is
          not for this person */}
      {msg.raw && rolled?.by !== "service" && !s.auto_locked && <ServiceDetails message={msg.raw} />}
      {s.auto_locked ? (
        // службу обновляет тот, кто её ставил (приложение для Windows): переключатель здесь не действует
        <p className="muted upd__locked">{t("updates.locked")}</p>
      ) : (
        <>
          <Row label={t("updates.auto")}>
            <Switch
              label={t("updates.auto")}
              checked={s.auto}
              disabled={!write || act.toggle.isPending}
              onChange={(v) => act.toggle.mutate(v)}
            />
          </Row>
          {/* how to update by hand: only when there is something to update */}
          {!canInstall(s) && s.latest && <p className="muted">{t(`updates.manual_${s.install}`)}</p>}
        </>
      )}
      <div>
        <Button
          variant="outline"
          isDisabled={busy}
          isPending={act.check.isPending}
          onPress={() => act.check.mutate()}
        >
          {t("updates.check")}
        </Button>
      </div>
      {err && (
        <div className="fielderr" role="alert">
          <p>
            {err instanceof ApiError && err.status
              ? problemTitle(err.code, err.status, err.title)
              : t("region.offline")}
          </p>
          {err instanceof ApiError && err.detail && <ServiceDetails message={err.detail} />}
        </div>
      )}
    </section>
  );
}
