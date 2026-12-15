// Доступ из облачных чатов (OAuth службы): состояние, включение, адрес, ожидающие входы и выданный доступ.
// Тот же GET /cloud-access читает мастер «Подключения» (feat/connections): 404 — шаг скрыт.
import { queryOptions } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { components } from "../../api/schema";

export type CloudAccess = components["schemas"]["CloudAccess"];
export type CloudSignIn = components["schemas"]["CloudSignIn"];
export type CloudGrant = components["schemas"]["CloudGrant"];
export type CloudCrystal = { id: string; name: string; main: boolean; team: boolean };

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

export const startCloud = async () => data(await api.POST("/cloud-access/start"));
export const stopCloud = async () => data(await api.POST("/cloud-access/stop"));
export const checkCloud = async () => data(await api.POST("/cloud-access/check"));
export const openCloudWindow = async () => data(await api.POST("/cloud-access/window"));
export const setCloudAddress = async (address: string | null) =>
  data(await api.PUT("/cloud-access/address", { body: { address } }));
export const decideSignIn = async (
  id: string,
  decision: "approve" | "deny",
  write: boolean,
  crystals: string[],
) =>
  data(
    await api.POST("/cloud-access/requests/{id}", {
      params: { path: { id } },
      body: { decision, write, ...(decision === "approve" ? { crystals } : {}) },
    }),
  );
export async function revokeGrant(id: string): Promise<void> {
  await api.DELETE("/cloud-access/grants/{id}", { params: { path: { id } } });
}
