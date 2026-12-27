import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { desktop, updateNow } from "../../ui/desktop";
import { Row, Switch } from "../settings/Row";
import { intoView } from "../settings/turn";
import { canInstall, readMessage, type UpdateStatus, useUpdateActions, useUpdates } from "./updates";
import "./i18n/load";

/** «Версия» alone: the service does not update itself for this person (a team server, a service without /updates). */
export function VersionRow({ shown }: { shown?: boolean }) {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  if (!session.data) return null;
  return (
    <Row ref={shown ? intoView : undefined} label={t("updates.row")}>
      <span className="setvalue">{session.data.amem_version}</span>
    </Row>
  );
}

/** «Общие → Программа»: the version with one line of its state and one button, and the switch of the updates.
 * shown — the person came for this row: it is scrolled into view. */
export function UpdatesSection({ shown }: { shown?: boolean }) {
  const s = useUpdates().data;
  return s ? <Updates s={s} shown={shown} /> : <VersionRow shown={shown} />;
}

function Updates({ s, shown }: { s: UpdateStatus; shown?: boolean }) {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  const act = useUpdateActions();
  // the Windows app updates itself: «Обновить» asks it to check and install now, whatever its tray switch says
  const app = !!desktop();
  // its service opened in a browser: the app still updates it, so the advice is its tray menu alone
  const tray = s.auto_locked && (app || s.install === "source");
  const qc = useQueryClient();
  const appUpdate = useMutation({
    mutationFn: updateNow,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["updates"] }),
  });
  const write = session.data?.can_write !== false;
  const busy = s.state === "checking" || s.state === "installing" || s.state === "restarting";
  const error = act.toggle.error ?? act.check.error ?? act.install.error ?? act.retry.error;
  const { known, raw } = readMessage(s.message);
  const said = known.map((m) => t(m.key, { v: m.v })).join(" · ");
  const latest = s.latest;
  // a version that came after the one that did not install is offered; the same one is only tried again
  const rolled = s.rolled_back && s.rolled_back.version !== latest?.version && latest ? null : s.rolled_back;
  const offered = !rolled && latest && s.state === "available" ? latest : null;

  const problem = error
    ? errorText(error, t("region.offline"))
    : appUpdate.isError
      ? t("updates.state_failed")
      : busy || appUpdate.isSuccess
        ? ""
        : rolled
          ? t("updates.rolled_back", { v: rolled.version, reason: rolled.reason })
          : s.state === "failed"
            ? t("updates.state_failed")
            : "";
  const state = (): ReactNode => {
    // the app closes before its installer starts, so this is what the person reads until then
    if (appUpdate.isPending || appUpdate.data) return t("updates.app_restarting");
    // the service saw the release, the app's own list has none: «Обновлений нет» would deny it
    if (appUpdate.isSuccess) return t(latest ? "updates.app_none" : "updates.msg.none");
    if (s.state === "ready" || s.state === "restarting") return said || t(`updates.state_${s.state}`);
    if (busy) return said || t(`updates.${s.state}`, { v: latest?.version ?? "" });
    if (!offered) return said;
    const name = t("updates.available", { v: offered.version });
    return (
      <>
        {offered.url ? (
          <a href={offered.url} target="_blank" rel="noopener noreferrer">
            {name}
          </a>
        ) : (
          name
        )}
        {!app && !tray && !canInstall(s) && ` · ${t(`updates.manual_${s.install}`)}`}
        {said && ` · ${said}`}
      </>
    );
  };
  const now = problem ? "" : state();
  const button = () => {
    if (rolled && write)
      return (
        <Press wait={act.retry.isPending || busy} onPress={() => act.retry.mutate()}>
          {t("updates.retry")}
        </Press>
      );
    if (offered && write && (app || canInstall(s)))
      return (
        <Press
          first
          wait={app ? appUpdate.isPending || !!appUpdate.data : act.install.isPending}
          onPress={() => (app ? appUpdate.mutate() : act.install.mutate())}
        >
          {t("updates.install")}
        </Press>
      );
    return (
      <Press wait={act.check.isPending || busy} onPress={() => act.check.mutate()}>
        {t(s.state === "failed" ? "updates.retry" : "updates.check")}
      </Press>
    );
  };
  // what the service says in its own words is for the one who repairs it. A rolled back version is told in the line,
  // and the English advice about the way of installing is not for a person of the Windows app;
  // the reason of the app itself is in one language, with addresses in it
  const own = raw && s.rolled_back?.by !== "service" && !s.auto_locked ? raw : "";
  const details = appUpdate.isError ? String(appUpdate.error) : own;
  const about =
    rolled?.by === "app"
      ? t("updates.retry_app")
      : tray
        ? t("updates.locked")
        : s.auto_locked
          ? t("error.code.auto_update_off")
          : "";
  return (
    <>
      <Row
        ref={shown ? intoView : undefined}
        label={t("updates.row")}
        info={details ? <span className="upd__raw">{details}</span> : about}
        tone={details ? "warning" : "info"}
        hint={
          problem ? (
            <span className="fielderr upd__raw" role="alert">
              {problem}
            </span>
          ) : (
            now && <span role="status">{now}</span>
          )
        }
      >
        <span className="setvalue">{s.current}</span>
        {button()}
      </Row>
      {/* обновлениями ведает приложение для Windows или настройка службы: переключатель не действует */}
      {!s.auto_locked && (
        <Row label={t("updates.auto")}>
          <Switch
            label={t("updates.auto")}
            checked={s.auto}
            disabled={!write || act.toggle.isPending}
            onChange={(v) => act.toggle.mutate(v)}
          />
        </Row>
      )}
    </>
  );
}

/** The one button of the row: filled only when there is something to install. */
function Press({
  first,
  wait,
  onPress,
  children,
}: {
  first?: boolean;
  wait: boolean;
  onPress: () => void;
  children: string;
}) {
  return (
    <Button size="sm" variant={first ? "primary" : "outline"} isPending={wait} onPress={onPress}>
      {children}
    </Button>
  );
}
