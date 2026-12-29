import type { TFunction } from "i18next";
import { canInstall, postponed, readMessage, type UpdateMark, type UpdateStatus } from "./updates";

type Action = "check" | "install" | "retry" | "restart";
export type Press = { action: Action; button: Action; status: UpdateStatus };
type Attempt = Press & {
  state: "idle" | "pending" | "success" | "error";
  error?: string;
  updated?: boolean;
};

type Version = {
  value: string;
  url?: string | null;
  advice?: string;
  info?: string;
  tone?: "warning" | "info";
  fault?: string;
  why?: string;
  busy?: boolean;
  button: Action | null;
  action: Action | null;
};

/** One status, one button. A refusal is about the status at the time of the press. */
export function versionRow(
  s: UpdateStatus,
  t: TFunction,
  { app, write, press }: { app: boolean; write: boolean; press?: Attempt },
): Version {
  const row = (value: string, action: Action | null, more?: Partial<Version>): Version => ({
    value,
    action,
    button: action,
    ...more,
  });
  if (s.install === "docker") return row(t("updates.manual_docker"), null, { info: t("updates.docker") });

  const { known, raw } = readMessage(s.message, s.backup_issue);
  // In the browser the Windows service directs the person to the tray menu.
  const tray = s.auto_locked && (app || s.install === "source");
  const about = tray ? t("updates.locked") : s.auto_locked ? t("error.code.auto_update_off") : "";
  const own = raw && s.rolled_back?.by !== "service" && !s.auto_locked ? raw : "";
  const hint = { info: own || about, tone: own ? "warning" : "info" } as const;
  const mark = (key: UpdateMark) => known.find((m) => m.key === key);
  const pending = press?.state === "pending" ? press.action : null;
  const failed = press?.state === "error" && press.status === s ? press : undefined;
  const waiting = (value: string, action: Action | null) =>
    row(value, action, { busy: true, button: press?.button ?? action });
  if (pending === "check" || s.state === "checking") return waiting(t("updates.checking"), "check");
  if (app && (pending === "install" || press?.updated))
    return waiting(t("updates.app_restarting"), "install");
  if (pending === "install" || s.state === "installing") return waiting(t("updates.installing"), "install");
  if (pending === "retry") return waiting(s.current, "retry");

  const restartAccepted = press?.action === "restart" && press.state === "success";
  if (pending === "restart" || s.state === "ready" || s.state === "restarting") {
    const installed = s.state === "ready" && mark("installed_restart");
    const value = installed
      ? t("updates.msg.installed_restart", { v: installed.v })
      : t("updates.restarting");
    const requested = pending === "restart" || restartAccepted;
    const action = write && (s.can_restart || requested) ? "restart" : null;
    if (pending || s.state === "restarting" || (restartAccepted && !s.can_restart))
      return waiting(value, action);
    if (failed?.action === "restart")
      return row(value, action, { fault: t("updates.not_updated"), why: failed.error });
    return row(value, action, hint);
  }

  const latest = s.latest;
  // A newer offer supersedes an earlier rollback. The same release needs the service's retry operation.
  const rolled = latest && s.rolled_back?.version !== latest.version ? null : s.rolled_back;
  if (rolled) {
    const warning = rolled.by === "app" ? `${t("updates.retry_app")}\n` : "";
    const reason = failed?.error || t("updates.rolled_back", { v: rolled.version, reason: rolled.reason });
    return row(s.current, write ? "retry" : "check", {
      fault: t("updates.not_updated"),
      why: warning + reason,
    });
  }

  const offered = s.state === "available" && latest;
  if (!offered && (failed?.action === "check" || mark("check_failed") || mark("check_limited"))) {
    return row(s.current, "check", {
      fault: t("updates.unchecked"),
      why: failed?.error || t(mark("check_limited") ? "updates.msg.check_limited" : "updates.offline"),
      button: "retry",
    });
  }

  const install = write && (app || canInstall(s));
  const interrupted = offered && postponed(raw, offered.version);
  if (s.state === "failed" || failed?.action === "install" || interrupted) {
    // A restart failure may also carry a release. Installing it would be a different step.
    const action = install && latest ? "install" : "check";
    const installFailed = !raw || raw.startsWith(`Update to ${latest?.version} failed`);
    const again = interrupted || failed?.action === "install" || installFailed;
    const reason = interrupted ? `${t("updates.incomplete")}\n${raw}` : own || t("updates.incomplete");
    return row(s.current, action, {
      fault: t("updates.not_updated"),
      why: failed?.error || reason,
      button: again && action === "install" ? "retry" : action,
    });
  }

  if (offered) {
    const action = install ? "install" : "check";
    if (app && press?.state === "success" && press.action === "install" && press.status === s)
      return row(t("updates.app_none"), action, hint);
    return row(t("updates.available", { v: offered.version }), action, {
      ...hint,
      url: offered.url,
      advice: !app && !tray && !canInstall(s) ? t(`updates.manual_${s.install}`) : undefined,
    });
  }
  return row(mark("none") ? t("updates.current", { v: s.current }) : s.current, "check", hint);
}
