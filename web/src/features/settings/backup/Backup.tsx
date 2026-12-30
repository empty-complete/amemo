import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError, errorText } from "../../../api/errors";
import type { components, operations } from "../../../api/schema";
import { useFolderPicker } from "../../../ui/pickFolder";
import { Select } from "../../../ui/Select";
import { failed } from "../../write/submitQueue";
import { Gray, Group, Row, Switch } from "../Row";
import { intoView, onPhone } from "../turn";
import { backupFault, lastCopy } from "./words";
import "./backup.css";

type Change = operations["putAutobackup"]["requestBody"]["content"]["application/json"];
const queryKey = ["autobackup"];

// The name of the last folder stays at the end. Only a cut path has a hint (shell/Hint).
function Path({ text }: { text: string }) {
  const end = text.length - 2;
  const at = Math.max(text.lastIndexOf("/", end), text.lastIndexOf("\\", end), 0);
  return (
    <span className="backup-path" data-tip="">
      <span data-part>{text.slice(0, at)}</span>
      <span data-part>{text.slice(at)}</span>
    </span>
  );
}

/** Only the first press asks for a folder. The service keeps the last good time across changes of folder. */
export function Backup({ shown }: { shown: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const picker = useFolderPicker();
  const [typed, type] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pending = useRef<(() => void) | undefined>(undefined);
  const issue = useId();
  useEffect(() => {
    if (shown) intoView(panel.current);
  }, [shown]);
  // Removing the field need not fire blur. Enter, Escape and blur all spend the pending edit.
  useEffect(() => () => pending.current?.(), []);
  const view = useQuery({
    queryKey,
    queryFn: async ({ signal }) => data(await api.GET("/autobackup", { signal })),
    refetchInterval: (q) => (q.state.data?.state === "running" ? 1000 : 30_000),
  });
  const saved = async (next: components["schemas"]["Autobackup"]) => {
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, next);
    type(undefined);
    if (!next.on) void client.invalidateQueries({ queryKey: ["needs"] });
  };
  const refusal = (error: unknown) => {
    const fallback = errorText(error, t("autoBackup.failed"));
    const code = error instanceof ApiError && error.status && error.code;
    return code ? backupFault(t, code, null, fallback) : fallback;
  };
  const save = useMutation({
    mutationFn: async (change: Change | "run") => {
      if (change === "run") return data(await api.POST("/autobackup/run"));
      const next = data(await api.PUT("/autobackup", { body: change }));
      // A paused schedule needs an explicit first copy, even if the person left while we tried the folder.
      if (!change.folder || next.on || next.state === "running") return next;
      await saved(next);
      return data(await api.POST("/autobackup/run"));
    },
    onSuccess: saved,
    onError: (error, change) => {
      if (change === "run" || !change.folder) return;
      const el = panel.current;
      if (!el || el.closest("[inert]") || (onPhone() && el.closest(".setview[data-menu]")))
        failed(`${t("autoBackup.title")}: ${refusal(error)}`);
    },
  });
  // Even an identical poll must refresh «Just now» once the minute is over.
  void view.dataUpdatedAt;
  const s = view.data;
  const running = s?.state === "running";
  const busy = save.isPending || picker.open;
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !running) void client.invalidateQueries({ queryKey: ["needs"] });
    was.current = running;
  }, [client, running]);
  const editing = typed !== undefined;
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);
  const change = save.variables;
  const row =
    change === "run" || (change?.folder && change.folder === s?.folder)
      ? "run"
      : change && Object.keys(change)[0];
  const fault = (id: string) => (row === id && save.error ? refusal(save.error) : "");
  const error = fault("folder");
  useEffect(() => {
    if (error) input.current?.focus();
  }, [error]);
  const cancel = () => {
    pending.current = undefined;
    type(undefined);
    save.reset();
  };
  const folder = s?.folder;
  const take = (path: string) => {
    if (busy) return;
    pending.current = undefined;
    if (!path || path === folder) return cancel();
    save.mutate(folder ? { folder: path } : { folder: path, on: true });
  };
  const choose = async () => {
    save.reset();
    if (!picker.available) return type(folder ?? "");
    const path = await picker.pick(folder);
    if (path) take(path);
    else if (path === undefined) type(folder ?? "");
  };
  const label = t("autoBackup.on");
  const unread = view.isError && !s;
  return (
    <div data-need="autobackup" tabIndex={-1} ref={panel}>
      <Group title={t("autoBackup.title")}>
        <Row label={label} fault={unread ? t("autoBackup.unread") : fault("on")}>
          {s ? (
            <Switch
              label={label}
              checked={s.on}
              disabled={busy}
              onChange={(on) => {
                if (on && !folder) void choose();
                else save.mutate({ on });
              }}
            />
          ) : unread ? (
            <Button size="sm" variant="outline" onPress={() => void view.refetch()}>
              {t("region.retry")}
            </Button>
          ) : (
            <Gray of="switch" />
          )}
        </Row>
        {(editing || folder || error) && (
          <Row
            label={t("autoBackup.folder")}
            value={!editing && folder ? <Path text={folder} /> : null}
            fault={error && <span id={issue}>{error}</span>}
          >
            {editing ? (
              <input
                ref={input}
                className="fld"
                aria-label={t("autoBackup.pathLabel")}
                placeholder={t("autoBackup.pathLabel")}
                aria-invalid={!!error}
                aria-describedby={error ? issue : undefined}
                spellCheck={false}
                value={typed}
                readOnly={busy}
                onChange={(e) => {
                  save.reset();
                  const path = e.target.value.trim();
                  pending.current = path ? () => take(path) : undefined;
                  type(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || busy) return;
                  if (e.key === "Escape" || e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === "Escape") cancel();
                    else take(typed.trim());
                  }
                }}
                onBlur={() => {
                  if (pending.current) pending.current();
                  else if (typed === folder && !busy) cancel();
                }}
              />
            ) : (
              <Button size="sm" variant="outline" isPending={busy} onPress={() => void choose()}>
                {t("autoBackup.choose")}
              </Button>
            )}
          </Row>
        )}
        {s && folder && (
          <>
            <Row label={t("autoBackup.every")} fault={fault("every")}>
              <Select
                label={t("autoBackup.every")}
                value={s.every}
                disabled={busy}
                onChange={(every) => save.mutate({ every: every as typeof s.every })}
              >
                {(["day", "week", "month"] as const).map((id) => (
                  <option key={id} value={id}>
                    {t(`autoBackup.${id}`)}
                  </option>
                ))}
              </Select>
            </Row>
            <Row label={t("autoBackup.count")} fault={fault("keep")}>
              <Select
                label={t("autoBackup.count")}
                value={String(s.keep)}
                disabled={busy}
                onChange={(keep) => save.mutate({ keep: Number(keep) as typeof s.keep })}
              >
                {[3, 5, 10, 30].map((n) => (
                  <option key={n} value={String(n)}>
                    {n}
                  </option>
                ))}
              </Select>
            </Row>
            <Row
              label={t("autoBackup.last")}
              value={
                <span role="status">
                  {running ? t("autoBackup.busy") : lastCopy(s.last, t, i18n.language)}
                </span>
              }
              fault={fault("run") || (s.reason && backupFault(t, s.reason, s.name))}
            >
              <Button
                size="sm"
                variant="outline"
                isDisabled={busy || running}
                isPending={running || (row === "run" && save.isPending)}
                onPress={() => save.mutate("run")}
              >
                {t("autoBackup.run")}
              </Button>
            </Row>
          </>
        )}
      </Group>
    </div>
  );
}
