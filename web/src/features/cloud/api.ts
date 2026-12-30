// Доступ из облачных чатов (OAuth службы): состояние, адрес в интернете, ожидающие входы, выданный доступ и ключи.
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { components, operations } from "../../api/schema";
import { visit } from "../connections/visit";
import type { Rights } from "../rights/rights";

export type CloudAccess = components["schemas"]["CloudAccess"];
export type CloudSignIn = components["schemas"]["CloudSignIn"];
export type CloudGrant = components["schemas"]["CloudGrant"];
type Decision = operations["decideCloudSignIn"]["requestBody"]["content"]["application/json"];
type KeyWanted = operations["createAccessKey"]["requestBody"]["content"]["application/json"];
type Grants = operations["listCloudGrants"]["responses"]["200"]["content"]["application/json"];
export type RestoredGrant = Grants["restored"][number];
export type NewKey = operations["createAccessKey"]["responses"]["201"]["content"]["application/json"];

/** Страница Claude, где имя и адрес нового коннектора уже заполнены; добавляет его сам человек. */
const CLAUDE_PAGE = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=amemo";
export const claudeLink = (url: string): string => `${CLAUDE_PAGE}&connectorUrl=${encodeURIComponent(url)}`;
/** У ChatGPT такой ссылки нет: открывается его страница, адрес человек вставляет сам. */
export const CHATGPT_PAGE = "https://chatgpt.com/plugins";

export const POLL = 3000; // мс: вход из чата, пропавший адрес и новый доступ видны сами, пока экран открыт

/** null — доступа из облака у этой службы нет (сервер команды, общая служба). */
export const cloudAccess = queryOptions({
  queryKey: ["cloud-access"],
  queryFn: async (): Promise<CloudAccess | null> => {
    try {
      return data(await api.GET("/cloud-access"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
});
export const cloudSignIns = queryOptions({
  queryKey: ["cloud-access", "requests"],
  queryFn: async () => data(await api.GET("/cloud-access/requests")),
});
export const cloudGrants = queryOptions({
  queryKey: ["cloud-access", "grants"],
  queryFn: async () => data(await api.GET("/cloud-access/grants")).grants,
});
/** Доступ, выключенный восстановлением копии: его можно только дать заново или убрать. */
export const restoredGrants = queryOptions({
  queryKey: ["cloud-access", "restored"],
  queryFn: async () => data(await api.GET("/cloud-access/grants")).restored,
});

/** Адрес ещё делается: человек сейчас, скорее всего, в браузере — входит в Tailscale или разрешает адрес. */
export const addressPending = (s: CloudAccess | null | undefined): boolean =>
  !!s?.enabled && (s.state === "starting" || s.state === "needs_sign_in" || s.state === "needs_approval");

/** Для refetchIntervalInBackground: пока адрес делается, состояние спрашивается и тогда, когда окно закрыто
 * браузером. Вернулся человек — сразу: о возвращении говорит focus, видимость окна при этом меняется не всегда. */
export function useAskAway(): boolean {
  const client = useQueryClient();
  const pending = addressPending(client.getQueryData(cloudAccess.queryKey));
  useEffect(() => {
    if (!pending) return;
    const ask = () =>
      void client.refetchQueries({ queryKey: cloudAccess.queryKey, exact: true }, { cancelRefetch: false });
    window.addEventListener("focus", ask);
    return () => window.removeEventListener("focus", ask);
  }, [client, pending]);
  return pending;
}

export const startCloud = async (signal?: AbortSignal) =>
  data(await api.POST("/cloud-access/start", { signal }));
export const stopCloud = async () => data(await api.POST("/cloud-access/stop"));
export const checkCloud = async () => data(await api.POST("/cloud-access/check"));
export const openCloudWindow = async (signal?: AbortSignal) =>
  data(await api.POST("/cloud-access/window", { signal }));
export const setCloudAddress = async (address: string | null) =>
  data(await api.PUT("/cloud-access/address", { body: { address } }));
const decide = async (id: string, body: Decision) =>
  data(await api.POST("/cloud-access/requests/{id}", { params: { path: { id } }, body }));
/** Права, которые стоят на экране: каждый кристалл — своим именем и правом, каким его показывает строка. */
const shown = (rights: Rights) => ({
  own: rights.own.mode,
  cloud: rights.cloud.mode,
  crystals: Object.fromEntries(rights.crystals.map((c) => [c.id, c.effective])),
});
/** Пустить с этими правами. Код для страницы входа помнит visit: где бы ни пустили, «Приложения» его покажут. */
export async function allowSignIn(id: string, rights: Rights) {
  const done = await decide(id, { decision: "approve", ...shown(rights) });
  if (done.confirm) visit.code(id, done.confirm);
  return done;
}
export async function refuseSignIn(id: string) {
  const done = await decide(id, { decision: "deny" });
  visit.noCode(id);
  return done;
}
/** keepalive — страницу закрывают, запрос уходит вслед. */
export async function revokeGrant(id: string, keepalive = false): Promise<void> {
  await api.DELETE("/cloud-access/grants/{id}", { params: { path: { id } }, keepalive });
}
/** Новый ключ. rights: null — у ключа вместо прежнего остаются права прежнего. */
export const createKey = async (key: Omit<KeyWanted, "own" | "cloud" | "crystals">, rights: Rights | null) =>
  data(await api.POST("/cloud-access/keys", { body: { ...key, ...(rights && shown(rights)) } }));
/** amemo сам приходит с этим ключом по его адресу. */
export const checkKey = async (key: string) =>
  data(await api.POST("/cloud-access/keys/check", { body: { key } }));

/** Служба проверяет адрес помощника из интернета (http_cloud.CHECKING). */
export const CHECKING = "checking the address from the internet";

/** Правила Tailscale: какие компьютеры человека могут открыть публичный адрес (gate/main.go, policyPage). */
const POLICY_PAGE = "https://login.tailscale.com/admin/acls";
/** Страница правил, когда дело в них: сеть не даёт публичных адресов или ожидание назвало правила (страница разрешения
 * тогда говорит, что всё уже настроено). only — разрешать больше нечего, осталась она одна. */
export function policyPage(s: CloudAccess): { url: string; only: boolean } | null {
  if (!["not_covered", "funnel_off"].includes(detailKey(s.detail))) return null;
  return { url: POLICY_PAGE, only: s.action_url === POLICY_PAGE };
}

/** Причина службы (английская фраза) → её код; незнакомая — unknown. */
export function detailKey(detail: string | null): string {
  if (!detail) return "unknown";
  if (detail.includes("could not be checked from this computer")) return "not_from_here";
  if (detail.includes("stopped working")) return "lost";
  if (detail.startsWith("no public address")) return "no_address";
  if (detail.includes("not installed with this amemo")) return "not_shipped";
  if (detail.includes("is damaged")) return "damaged";
  if (detail.includes("does not allow public addresses")) return "funnel_off";
  if (detail.includes("policy may not cover")) return "not_covered";
  if (detail.includes("approve a new computer")) return "new_computer";
  if (detail.includes("cannot reach Tailscale")) return "no_tailscale";
  if (
    detail.includes("helper stopped") ||
    detail.includes("did not start") ||
    detail.includes("could not be prepared") ||
    detail.startsWith("cannot start") ||
    detail.includes("state directory")
  )
    return "stopped";
  if (detail.includes("was not finished")) return "not_finished";
  if (detail.includes("AMEMO_CLOUD_PORT=off")) return "port_off";
  if (detail.includes("must differ from the service port") || detail.includes("is the amemo service itself"))
    return "port_same";
  if (
    detail.includes("https name") ||
    detail.includes("public address is not available") ||
    detail.includes("about public addresses") ||
    detail.includes("no certificate") ||
    detail.includes("node is not running")
  )
    return "no_public";
  if (detail.includes("not checked")) return "not_checked";
  if (detail.includes("does not answer")) return "not_answering";
  if (detail.includes("is busy")) return "port_busy";
  return "unknown";
}
