// Провайдеры, которые отвечают за Каталиста: GET /chat/providers и GET /chat/providers/{provider}/models
// (amemo/agents/providers.py). Модели берутся у подключённого провайдера; своего списка моделей здесь нет.
import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { LocalError } from "../../api/errors";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { type Agent, profileOf, useConnections } from "../chat/api";
import { MAINTENANCE_KEY } from "../maintenance/api";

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

const modelsQuery = (provider: Provider | undefined) =>
  queryOptions({
    queryKey: modelsKey(provider?.id ?? "", provider?.client ?? ""),
    staleTime: 600_000,
    retry: false,
    queryFn: async () =>
      data(
        await api.GET("/chat/providers/{provider}/models", {
          params: { path: { provider: provider?.id ?? "" } },
        }),
      ),
  });

export const useModels = (provider: Provider | undefined) =>
  useQuery({ ...modelsQuery(provider), enabled: !!provider && usable(provider) });

/** The models of several providers, each under its own; one that does not answer has none. */
export function useModelsOf(providers: Provider[]) {
  const said = useQueries({ queries: providers.map((p) => modelsQuery(p)) });
  return providers.map((provider, i) => ({ provider, models: said[i]?.data?.models ?? [] }));
}

/** The model a provider starts with: the one it calls its default, else the first of its list. */
const firstOf = (models: Model[]) => (models.find((m) => m.aliases.includes("default")) ?? models[0])?.id;

type Choice = {
  provider: Provider;
  model?: string;
  effort?: string | null;
  /** The environment of the service keeps this agent: it takes no name, only the way back from an own model. */
  kept?: boolean;
  /** Who works in the background, while an own model goes on answering. */
  background?: boolean;
};

/** Who answers (linker) or checks (reviewer). The service tries the model before it keeps it; without a model the
 * provider starts with its own first one. */
export function useAgent(slot: "linker" | "reviewer") {
  const qc = useQueryClient();
  const { key } = useConnections();
  return useMutation({
    scope: { id: "chat-agents" },
    mutationFn: async (to: Choice | Agent) => {
      if (!("provider" in to)) {
        // back to who answered before; an agent the environment of the service keeps takes no name
        const profile = to.source === "env" ? null : profileOf(to);
        return data(await api.PUT("/chat/agents", { body: { slot, profile, effort: to.effort ?? null } }));
      }
      if (to.kept) return data(await api.PUT("/chat/agents", { body: { slot, profile: null } }));
      const model = to.model ?? firstOf((await qc.fetchQuery(modelsQuery(to.provider))).models);
      if (!model) throw new LocalError(i18n.t("maintenance.reason.models_unavailable"));
      const profile = `${to.provider.client}:${model}`;
      const body = { slot, profile, effort: to.effort ?? null, ...(to.background && { background: true }) };
      return data(await api.PUT("/chat/agents", { body }));
    },
    onSuccess: (now, to) => {
      qc.setQueryData(key, now);
      const read = qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
      // the list of the background work has nowhere else to know its new value from
      if ("background" in to && to.background) return read;
    },
  });
}

/** A sign-in or an install goes on in another window: the service looks again every few seconds and when the person
 * comes back. */
export function useWatch(on: boolean) {
  const { providers } = useRefresh();
  useQuery({
    queryKey: ["chat-providers-watch"],
    queryFn: providers,
    enabled: on,
    refetchInterval: 5_000,
    refetchOnWindowFocus: "always",
    retry: false,
    gcTime: 0,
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

/** OpenAI has two clients, by its active account: a choice kept under the other one is still OpenAI. */
const kin = (client: string) => (client === "codex-api" ? "codex" : client);
export const providerOf = (providers: Provider[] | undefined, client: string) =>
  providers?.find((p) => kin(p.client) === kin(client));

/** The connections of a stored order and of the helpers: each sign-in and each key is one. of — its provider. */
export const WAYS: Record<string, { of: string; key?: boolean }> = {
  "claude-code": { of: "claude" },
  codex: { of: "openai" },
  opencode: { of: "opencode" },
  "claude-api": { of: "claude", key: true },
  "codex-api": { of: "openai", key: true },
};

/** The program of a provider, where it has a name of its own. */
const PROGRAM: Record<string, string> = { claude: "Claude Code", openai: "Codex" };
export const programOf = (p: Provider) => PROGRAM[p.id] ?? p.name;

/** The provider can serve the keeper: its system login is signed in, or an API-key account is chosen. */
export const usable = (p: Provider) => ready(p) || p.accounts.some((a) => a.kind === "api_key" && a.active);

type Notices = components["schemas"]["CatalystNotices"];
export type Notice = components["schemas"]["CatalystNotice"];
/** back — the answer is taken back and the question stands again; undo — what it changed is as before. */
export type Word = "seen" | "yes" | "no" | "undo" | "back";

/** What Catalyst has to say beside the talk (GET /catalyst/notices): one thing at a time, and the offers that were
 * agreed to. One list for his figure, the panel, «Расходы» and «Договорились»; its words are in notices.ts. */
export function useNotices() {
  const qc = useQueryClient();
  const { scope, owner } = useConnections();
  const key = ["catalyst-notices", ...scope];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/catalyst/notices")),
    enabled: owner,
    // a new one can only come with a run of the background work, the list itself changes with an answer
    staleTime: 60_000,
    refetchInterval: 300_000,
    retry: false,
  });
  const answer = useMutation({
    scope: { id: "catalyst-notices" },
    mutationFn: async ({ id, word }: { id: string; word: Word }) =>
      data(await api.POST("/catalyst/notices/{id}", { params: { path: { id } }, body: { answer: word } })),
    onSuccess: (now: Notices, { word }) => {
      qc.setQueryData(key, now);
      // the answer has changed how he works
      if (word !== "seen") void qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
    },
  });
  return { query, answer };
}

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
