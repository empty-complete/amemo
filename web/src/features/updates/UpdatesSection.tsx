import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { desktop, updateNow } from "../../ui/desktop";
import { announce } from "../settings/Message";
import { Item, Row, Switch } from "../settings/Row";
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

type Action = "check" | "install" | "retry" | "restart";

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
  const restarting =
    act.restart.isPending ||
    s.state === "restarting" ||
    (s.state === "ready" && !s.can_restart && act.restart.isSuccess);
  const busy = checking || installing || restarting || act.retry.isPending || appUpdate.isPending;
  const [pressed, setPressed] = useState<Action>();
  useEffect(() => {
    if (!busy) setPressed(undefined);
  }, [busy]);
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

  // A scheduled check can fail while an earlier offer is still good.
  const unchecked = !!act.check.error || (!offered && (has("check_failed") || has("check_limited")));
  const failed = !!rolled || !!error || s.state === "failed" || appUpdate.isError;
  const fault = unchecked && !rolled ? "updates.unchecked" : failed ? "updates.not_updated" : null;
  const problem = !busy && fault ? t(fault) : "";
  const state = () => {
    if (checking || installing) return t(checking ? "updates.checking" : "updates.installing");
    if (appUpdate.isPending || appUpdate.data) return t("updates.app_restarting");
    if (appUpdate.isSuccess && latest) return t("updates.app_none");
    if (s.state === "ready" && has("installed_restart"))
      return t("updates.msg.installed_restart", { v: known.find((m) => m.v)?.v });
    if (s.state === "ready" || s.state === "restarting") return t("updates.restarting");
    if (problem || rolled) return s.current;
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
  const next = (): Action | null => {
    if (s.state === "ready" || restarting) {
      const requested = act.restart.isPending || act.restart.isSuccess;
      return write && (s.can_restart || requested) ? "restart" : null;
    }
    if (checking) return "check";
    if (installing) return "install";
    if (rolled && write) return "retry";
    if ((offered || (s.state === "failed" && latest)) && write && (app || canInstall(s))) return "install";
    return "check";
  };
  const action = next();
  const label = busy && pressed ? pressed : problem && action && action !== "restart" ? "retry" : action;
  const start = () => {
    if (!action || !label || busy) return;
    setPressed(label);
    for (const step of [act.check, act.install, act.retry, act.restart, appUpdate])
      if (step.isError) step.reset();
    if (action === "install" && app) appUpdate.mutate();
    else act[action].mutate();
  };
  // Only a short fault is in the row. The reason and the consequence of a Windows retry go behind its sign.
  const own = raw && s.rolled_back?.by !== "service" && !s.auto_locked ? raw : "";
  const why = () => {
    const warning = rolled?.by === "app" ? `${t("updates.retry_app")}\n` : "";
    const detail = (text: string) => <span className="upd__raw">{warning + text}</span>;
    if (error) return detail(errorText(error, t("region.offline")));
    if (rolled) return detail(t("updates.rolled_back", { v: rolled.version, reason: rolled.reason }));
    if (appUpdate.isError) return detail(String(appUpdate.error));
    if (unchecked) return t(has("check_limited") ? "updates.msg.check_limited" : "updates.offline");
    return own ? detail(own) : t("updates.incomplete");
  };
  const about = tray ? t("updates.locked") : s.auto_locked ? t("error.code.auto_update_off") : "";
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
        info={!problem && !busy && (own || about)}
        value={<span role="status">{state()}</span>}
        fault={problem}
        why={problem && why()}
      >
        {label && (
          <Button
            size="sm"
            variant={label === "install" || label === "restart" ? "primary" : "outline"}
            isPending={busy || !!appUpdate.data}
            onPress={start}
          >
            {(busy || appUpdate.data) && <span className="setwheel" aria-hidden="true" />}
            {t(`updates.${label}`)}
          </Button>
        )}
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
