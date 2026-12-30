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
import { type UpdateStatus, useUpdateActions, useUpdates } from "./updates";
import { type Press, versionRow } from "./version";
import "./i18n/load";
import "./updates.css";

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
  const qc = useQueryClient();
  const appUpdate = useMutation({
    mutationFn: updateNow,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["updates"] }),
  });
  const write = session.data?.can_write !== false;
  const [press, setPress] = useState<Press>();
  const windows = app && press?.action === "install";
  const step = press && (windows ? appUpdate : act[press.action]);
  const error = step?.isError
    ? windows
      ? String(step.error)
      : errorText(step.error, t("region.offline"))
    : undefined;
  const updated = windows && !!appUpdate.data;
  const attempt = press && step && { ...press, state: step.status, error, updated };
  const row = versionRow(s, t, { app, write, press: attempt });
  const { action, button, busy } = row;
  useEffect(() => {
    if (!press || busy) return;
    if (press.status !== s || (step?.isSuccess && !windows)) setPress(undefined);
  }, [press, busy, s, step?.isSuccess, windows]);
  const version = useRef(s.current);
  useEffect(() => {
    if (version.current !== s.current) announce({ text: t("updates.now", { v: s.current }) });
    version.current = s.current;
  }, [s.current, t]);
  const start = () => {
    if (!action || !button || busy) return;
    setPress({ action, button, status: s });
    if (action === "install" && app) appUpdate.mutate();
    else act[action].mutate();
  };
  const ref = shown ? intoView : undefined;
  if (s.install === "docker")
    return <Row ref={ref} label={t("updates.row")} info={row.info} value={row.value} />;
  return (
    <>
      <Row
        ref={ref}
        label={t("updates.row")}
        info={row.info}
        tone={row.tone}
        value={
          <span role="status">
            {row.url ? (
              <a href={row.url} target="_blank" rel="noopener noreferrer">
                {row.value}
              </a>
            ) : (
              row.value
            )}
            {row.advice && ` · ${row.advice}`}
          </span>
        }
        fault={row.fault}
        why={row.why && <span className="upd__raw">{row.why}</span>}
      >
        {button && (
          <Button
            size="sm"
            variant={button === "install" || button === "restart" ? "primary" : "outline"}
            isPending={busy}
            onPress={start}
          >
            {busy && <span className="setwheel" aria-hidden="true" />}
            {t(`updates.${button}`)}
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
