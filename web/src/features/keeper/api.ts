// Провайдеры агентов Хранителя: GET /chat/providers и GET /chat/providers/{provider}/models
// (amemo/agents/providers.py). Модели берутся у подключённого провайдера; своего списка моделей здесь нет.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type Provider = components["schemas"]["AgentProvider"];
export type ProviderModels = components["schemas"]["ProviderModels"];
export type Model = ProviderModels["models"][number];
export const PROVIDERS_KEY = ["chat-providers"] as const;
// у OpenAI список зависит от активного аккаунта (вход Codex или ключ API), поэтому в ключе есть клиент
const modelsKey = (provider: string, client?: string) =>
  (client ? ["chat-models", provider, client] : ["chat-models", provider]) as readonly string[];

/** Провайдер готов отдать модели: установлен и вход выполнен (или задан ключ). */
export const ready = (p: Provider | undefined) =>
  !!p &&
  p.installed &&
  (p.account.state === "signed_in" || p.account.state === "api_key" || p.account.state === "unknown");

export function useProviders(enabled: boolean) {
  return useQuery({
    queryKey: PROVIDERS_KEY,
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => data(await api.GET("/chat/providers")),
  });
}

export function useModels(provider: Provider | undefined) {
  return useQuery({
    queryKey: modelsKey(provider?.id ?? "", provider?.client ?? ""),
    enabled: !!provider && usable(provider),
    staleTime: 600_000,
    retry: false,
    queryFn: async () =>
      data(
        await api.GET("/chat/providers/{provider}/models", {
          params: { path: { provider: provider?.id ?? "" } },
        }),
      ),
  });
}

/** «Обновить»: служба перечитывает провайдера мимо своего кэша. */
export function useRefresh() {
  const qc = useQueryClient();
  return {
    models: async (provider: Provider) =>
      qc.setQueryData(
        modelsKey(provider.id, provider.client),
        data(
          await api.GET("/chat/providers/{provider}/models", {
            params: { path: { provider: provider.id }, query: { refresh: true } },
          }),
        ),
      ),
    providers: async () =>
      qc.setQueryData(
        PROVIDERS_KEY,
        data(await api.GET("/chat/providers", { params: { query: { refresh: true } } })),
      ),
  };
}

export const providerOf = (providers: Provider[] | undefined, client: string) =>
  providers?.find((p) => p.client === client);

export type Account = components["schemas"]["KeeperAccount"];

/** The provider can serve the keeper: its system login is signed in, or an API-key account is chosen. */
export const usable = (p: Provider) => ready(p) || p.accounts.some((a) => a.kind === "api_key" && a.active);

/** Accounts of a provider: add an API key, choose the active account, remove one, open the sign-in. */
export function useAccounts() {
  const qc = useQueryClient();
  const done = (v: { providers: Provider[] }, provider: string) => {
    qc.setQueryData(PROVIDERS_KEY, v);
    void qc.invalidateQueries({ queryKey: modelsKey(provider) });
    void qc.invalidateQueries({ queryKey: ["chat-agents"] });
    void qc.invalidateQueries({ queryKey: ["maintenance"] });
  };
  return {
    add: useMutation({
      mutationFn: async (b: { provider: string; label: string; key: string }) =>
        data(
          await api.POST("/chat/providers/{provider}/accounts", {
            params: { path: { provider: b.provider } },
            body: { label: b.label, key: b.key },
          }),
        ),
      onSuccess: (v, b) => done(v, b.provider),
    }),
    choose: useMutation({
      mutationFn: async (b: { provider: string; active: string }) =>
        data(
          await api.PUT("/chat/providers/{provider}/accounts", {
            params: { path: { provider: b.provider } },
            body: { active: b.active },
          }),
        ),
      onSuccess: (v, b) => done(v, b.provider),
    }),
    remove: useMutation({
      mutationFn: async (b: { provider: string; account: string }) =>
        data(
          await api.DELETE("/chat/providers/{provider}/accounts/{account}", {
            params: { path: { provider: b.provider, account: b.account } },
          }),
        ),
      onSuccess: (v, b) => done(v, b.provider),
    }),
    login: useMutation({
      mutationFn: async (provider: string) =>
        data(await api.POST("/chat/providers/{provider}/login", { params: { path: { provider } } })),
    }),
  };
}
