// Обновления amemo (спецификация обновлений, разд. 3–4): статус службы, переключатель, проверка и установка.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api, data } from "../../api/client";
import { ApiError, backupText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type UpdateStatus = components["schemas"]["UpdateStatus"];

/** Сама служба ставит только из pipx, uv и pip; Docker и исходники обновляет человек. */
export const canInstall = (s: UpdateStatus) =>
  s.install === "pipx" || s.install === "uv" || s.install === "pip";

/** Как часто спрашивать: пока что-то идёт — часто, ждём перезапуска — раз в 5 с, иначе раз в 10 минут. */
export function pollEvery(s: UpdateStatus | undefined): number {
  if (!s) return 10 * 60_000;
  if (s.state === "checking" || s.state === "installing") return 2_000;
  if (s.state === "ready" || s.state === "restarting") return 5_000;
  return 10 * 60_000;
}

// версия, с которой открыта страница: первая увиденная. Сменилась — служба перезапустилась на новой.
let opened: string | null = null;
const subs = new Set<() => void>();
export function noteVersion(v: string) {
  if (opened === null) {
    opened = v;
    for (const s of subs) s();
  }
}
export const resetOpened = () => {
  opened = null;
};
export const useOpenedVersion = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => opened,
    () => opened,
  );

/** Статус обновлений. Старая служба без /updates (404) — undefined, тихо и без повторов. */
export function useUpdates() {
  return useQuery({
    ...q.updates(),
    refetchInterval: (query) => pollEvery(query.state.data),
    refetchOnWindowFocus: true,
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
    select: (s) => {
      noteVersion(s.current);
      return s;
    },
  });
}

export function useUpdateActions() {
  const qc = useQueryClient();
  const put = (s: UpdateStatus) => qc.setQueryData(["updates"], s);
  return {
    toggle: useMutation({
      mutationFn: async (auto: boolean) => data(await api.PUT("/updates", { body: { auto } })),
      onSuccess: put,
    }),
    check: useMutation({
      mutationFn: async () => data(await api.POST("/updates/check")),
      onSuccess: put,
    }),
    install: useMutation({
      mutationFn: async () => data(await api.POST("/updates/install")),
      onSuccess: put,
    }),
    restart: useMutation({
      mutationFn: async () => data(await api.POST("/updates/restart")),
      onSuccess: put,
    }),
    retry: useMutation({
      mutationFn: async () => data(await api.POST("/updates/retry")),
      onSuccess: put,
    }),
  };
}

// The row uses these marks to choose its state. An empty mark needs no other words.
export type UpdateMark = "none" | "installed_restart" | "check_limited" | "check_failed";
const KNOWN: [RegExp, UpdateMark | ""][] = [
  [/^No updates available\.$/, "none"],
  [/^Updates have not been checked yet\.$/, ""],
  [
    /^(Checking for releases|Installing the update|Update installed|Restarting the service|Update failed)\.$/,
    "",
  ],
  // shown from the status field rolled_back, with the button to try again
  [/^The update to (\S+) failed: .+$/, ""],
  [/^Installing (\S+)\.$/, ""],
  [/^Another amemo process is installing the update\.$/, ""],
  [/^Version (\S+) is available and the service will install it automatically\.$/, ""],
  [/^Version (\S+) is available\. Select Update(?: now)? or run amemo update install\.$/, ""],
  [/^Update (\S+) installed\. The service will restart when idle\.$/, ""],
  [/^Update (\S+) installed\. Restart the service\.$/, "installed_restart"],
  [/^amemo was updated to (\S+)$/, ""],
  [/^Restarting into (\S+)\.$/, ""],
  // The HTTP status or network error stays in the service log and amemo update check.
  [/^Update check failed: GitHub: HTTP (?:403|429)\b.*$/, "check_limited"],
  [/^Update check failed: .+$/, "check_failed"],
];

/** _install leaves the release available. Keep the raw reason for the row and the status bar. */
export function postponed(raw: string, version: string) {
  return (
    raw.startsWith(`Update to ${version} postponed:`) ||
    raw.startsWith(`Check of ${version} postponed:`) ||
    raw.startsWith(`Update to ${version} was not installed:`)
  );
}

const BACKUP = /^Version \S+ is available, but a backup is required\b/;
/** A backup refusal uses the same local words as the install button; the other lines stay as they are. */
export function readMessage(message: string | null | undefined, backupIssue?: string) {
  const known: { key: UpdateMark; v?: string }[] = [];
  const raw: string[] = [];
  for (const line of (message ?? "").split("\n")) {
    const text = line.trim();
    if (!text) continue;
    if (BACKUP.test(text)) {
      raw.push(backupText(backupIssue));
      continue;
    }
    const hit = KNOWN.find(([re]) => re.test(text));
    if (!hit) raw.push(text);
    else if (hit[1]) known.push({ key: hit[1], v: text.match(hit[0])?.[1] });
  }
  return { known, raw: raw.join("\n") };
}
