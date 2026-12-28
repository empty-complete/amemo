// Доступ из облачных чатов (OAuth службы): состояние, включение, адрес, ожидающие входы и выданный доступ.
// Тот же GET /cloud-access читает мастер «Подключения» (feat/connections): 404 — шаг скрыт.
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import type { components, operations } from "../../api/schema";
import type { Rights } from "../rights/rights";

export type CloudAccess = components["schemas"]["CloudAccess"];
export type CloudSignIn = components["schemas"]["CloudSignIn"];
export type CloudGrant = components["schemas"]["CloudGrant"];
type Decision = operations["decideCloudSignIn"]["requestBody"]["content"]["application/json"];

/** Имя чата по адресу, куда уходит вход (как oauth.KNOWN_HOSTS): имени, которым чат назвал себя, не верим. */
const CHATS: Record<string, string> = {
  "claude.ai": "Claude",
  "claude.com": "Claude",
  "chatgpt.com": "ChatGPT",
};
export const chatName = (host: string): string => CHATS[host] ?? host;
/** Имя в строке доступа; у ключа адреса возврата нет, его назвал сам человек. */
export const appName = (who: Pick<CloudGrant, "redirect_host" | "client_name">): string =>
  who.redirect_host === null ? who.client_name : chatName(who.redirect_host);

/** Страница Claude, где имя и адрес нового коннектора уже заполнены; добавляет его сам человек. */
const CLAUDE_PAGE = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=amemo";
export const claudeLink = (url: string): string => `${CLAUDE_PAGE}&connectorUrl=${encodeURIComponent(url)}`;
/** У ChatGPT такой ссылки нет: открывается его страница, адрес человек вставляет сам. */
export const CHATGPT_PAGE = "https://chatgpt.com/plugins";

export const POLL = 3000; // мс: вход из чата, пропавший адрес и новый доступ видны сами, пока экран открыт

/** Решает и меняет только человек своей службы; прочим показано то же, но кнопки недоступны. */
export function usePerson(): boolean {
  const session = useQuery(q.session()).data;
  return !!session?.agent.startsWith("person:") && session.can_write !== false;
}

/** null — доступа из облака у этой службы нет (сервер команды, общая служба): раздел это говорит. */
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

export const startCloud = async () => data(await api.POST("/cloud-access/start"));
export const stopCloud = async () => data(await api.POST("/cloud-access/stop"));
export const checkCloud = async () => data(await api.POST("/cloud-access/check"));
export const openCloudWindow = async () => data(await api.POST("/cloud-access/window"));
export const setCloudAddress = async (address: string | null) =>
  data(await api.PUT("/cloud-access/address", { body: { address } }));
const decide = async (id: string, body: Decision) =>
  data(await api.POST("/cloud-access/requests/{id}", { params: { path: { id } }, body }));
/** Пустить с правами, которые стоят на экране: каждый кристалл — своим именем и правом, каким его показывает строка. */
export const allowSignIn = (id: string, rights: Rights) =>
  decide(id, {
    decision: "approve",
    own: rights.own.mode,
    cloud: rights.cloud.mode,
    crystals: Object.fromEntries(rights.crystals.map((c) => [c.id, c.effective])),
  });
export const refuseSignIn = (id: string) => decide(id, { decision: "deny" });
export async function revokeGrant(id: string): Promise<void> {
  await api.DELETE("/cloud-access/grants/{id}", { params: { path: { id } } });
}

/** Служба проверяет адрес помощника из интернета (http_cloud.CHECKING). */
export const CHECKING = "checking the address from the internet";

/** Слова ожидания: что его держит, если это известно, иначе plain — обычная фраза этого шага. */
export function waitKey(s: CloudAccess, plain: string): string {
  if (s.detail === CHECKING) return "cloud.checking";
  const key = detailKey(s.detail);
  return key === "unknown" ? plain : `cloud.detail.${key}`;
}

/** Правила Tailscale: какие компьютеры человека могут открыть публичный адрес (gate/main.go, policyPage). */
const POLICY_PAGE = "https://login.tailscale.com/admin/acls";
/** Страница правил, когда ожидание назвало их: страница разрешения тогда говорит, что всё уже настроено. only —
 * разрешать больше нечего, осталась она одна. */
export function policyPage(s: CloudAccess): { url: string; only: boolean } | null {
  if (detailKey(s.detail) !== "not_covered") return null;
  return { url: POLICY_PAGE, only: s.action_url === POLICY_PAGE };
}
/** Открытая человеком страница, если она из этого шага (разрешение или правила): для неё есть запасной путь. */
export const openedHere = (s: CloudAccess, opened: string | null): string | null =>
  opened === s.action_url || opened === policyPage(s)?.url ? opened : null;

/** Причина службы (английская фраза) → ключ перевода; незнакомая — общий текст и сама фраза. */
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
