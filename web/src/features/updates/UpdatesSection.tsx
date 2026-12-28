import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { desktop, updateNow } from "../../ui/desktop";
import { announce } from "../settings/Message";
import { Item, Row, Switch, Waiting } from "../settings/Row";
import { intoView } from "../settings/turn";
import { canInstall, readMessage, type UpdateStatus, useUpdateActions, useUpdates } from "./updates";
import "./i18n/load";

/** Plain version for a person without /updates. */
export function VersionRow({ shown }: { shown?: boolean }) {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  if (!session.data) return null;
  return (
    <Row ref={shown ? intoView : undefined} label={t("updates.row")} value={session.data.amem_version} />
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
  // «Обновить» asks the Windows app to check and install now, whatever its tray switch says.
  const app = !!desktop();
  // its service opened in a browser: the app still updates it, so the advice is its tray menu alone
  const tray = s.auto_locked && (app || s.install === "source");
  const qc = useQueryClient();
  const appUpdate = useMutation({
    mutationFn: updateNow,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["updates"] }),
  });
  const write = session.data?.can_write !== false;
  const checking = act.check.isPending || s.state === "checking";
  const installing = act.install.isPending || s.state === "installing";
  const busy = checking || installing || s.state === "restarting" || act.restart.isPending;
  const error = act.check.error ?? act.install.error ?? act.retry.error ?? act.restart.error;
  const { known, raw } = readMessage(s.message);
  const has = (key: string) => known.some((m) => m.key === `updates.msg.${key}`);
  const latest = s.latest;
  const version = useRef(s.current);
  useEffect(() => {
    if (version.current !== s.current) announce({ text: t("updates.now", { v: s.current }) });
    version.current = s.current;
  }, [s.current, t]);
  // a version that came after the one that did not install is offered; the same one is only tried again
  const rolled = s.rolled_back && s.rolled_back.version !== latest?.version && latest ? null : s.rolled_back;
  const offered = !rolled && latest && s.state === "available" ? latest : null;

  const unchecked = !!act.check.error || has("check_failed") || has("check_limited");
  const failed = !!act.install.error || s.state === "failed" || appUpdate.isError;
  const problem = busy
    ? ""
    : rolled
      ? t("updates.rolled_back", { v: rolled.version, reason: rolled.reason })
      : unchecked
        ? t("updates.unchecked")
        : failed
          ? t("updates.not_updated")
          : error
            ? errorText(error, t("region.offline"))
            : "";
  const state = () => {
    if (checking || installing)
      return <Waiting>{t(checking ? "updates.checking" : "updates.installing")}</Waiting>;
    if (appUpdate.isPending || appUpdate.data) return t("updates.app_restarting");
    if (appUpdate.isSuccess && latest) return t("updates.app_none");
    if (s.state === "ready" && has("installed_restart"))
      return t("updates.msg.installed_restart", { v: known.find((m) => m.v)?.v });
    if (s.state === "ready" || s.state === "restarting") return t("updates.restarting");
    if (problem) return s.current;
    if (has("none")) return t("updates.current", { v: s.current });
    if (!offered) return s.current;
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
      </>
    );
  };
  const button = () => {
    if (busy) return null;
    if (s.state === "ready")
      return s.can_restart && write ? (
        <Press first wait={false} onPress={() => act.restart.mutate()}>
          {t("updates.restart")}
        </Press>
      ) : null;
    if (rolled && write)
      return (
        <Press wait={act.retry.isPending} onPress={() => act.retry.mutate()}>
          {t("updates.retry")}
        </Press>
      );
    if (!unchecked && (offered || (failed && latest)) && write && (app || canInstall(s)))
      return (
        <Press
          first
          wait={app ? appUpdate.isPending || !!appUpdate.data : act.install.isPending}
          onPress={() => (app ? appUpdate.mutate() : act.install.mutate())}
        >
          {t(failed ? "updates.retry" : "updates.install")}
        </Press>
      );
    return (
      <Press wait={false} onPress={() => act.check.mutate()}>
        {t(unchecked || failed ? "updates.retry" : "updates.check")}
      </Press>
    );
  };
  // Raw service messages are for diagnostics. A rolled back version is told in the line,
  // and the English advice about the way of installing is not for a person of the Windows app;
  // the reason of the app itself is in one language, with addresses in it
  const own = raw && s.rolled_back?.by !== "service" && !s.auto_locked ? raw : "";
  const details = appUpdate.isError ? String(appUpdate.error) : own;
  const why = unchecked
    ? t(has("check_limited") ? "updates.msg.check_limited" : "updates.offline")
    : details
      ? (
        <span className="upd__raw">{details}</span>
      ) : (
        failed && t("updates.incomplete")
      );
  const about =
    rolled?.by === "app"
      ? t("updates.retry_app")
      : tray
        ? t("updates.locked")
        : s.auto_locked
          ? t("error.code.auto_update_off")
          : "";
  const ref = shown ? intoView : undefined;
  if (s.install === "docker")
    return (
      <Row ref={ref} label={t("updates.row")} info={t("updates.docker")} value={t("updates.manual_docker")} />
    );
  return (
    <>
      <Row
        ref={ref}
        label={t("updates.row")}
        info={!problem && (details || about)}
        value={checking || installing ? state() : <span role="status">{state()}</span>}
        fault={problem}
        why={why}
      >
        {button()}
      </Row>
      {!s.auto_locked && <Auto s={s} write={write} />}
    </>
  );
}

function Auto({ s, write, way }: { s: UpdateStatus; write: boolean; way?: string }) {
  const { t } = useTranslation();
  const { toggle } = useUpdateActions();
  const name = t("updates.auto");
  const fault = toggle.error && errorText(toggle.error, t("region.offline"));
  const control = (
    <Switch
      label={name}
      checked={s.auto}
      disabled={!write || toggle.isPending}
      onChange={(v) => toggle.mutate(v)}
    />
  );
  if (way) return <Item name={name} state={way} action={control} fault={fault} />;
  return (
    <Row label={name} fault={fault}>
      {control}
    </Row>
  );
}

export function AutoResult({ way }: { way: string }) {
  const s = useUpdates().data;
  const session = useQuery(q.session());
  if (!s || s.auto_locked || s.install === "docker") return null;
  return <Auto s={s} write={session.data?.can_write !== false} way={way} />;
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
