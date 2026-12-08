// Подключение Хранителя по образцу настроек Orca: агент по умолчанию, модель из списка провайдера, провайдеры с
// состоянием входа. Выбор сохраняется сразу. Вторая модель — только при «Проверять другой моделью».
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { type Agent, type Connections, useConnections } from "../chat/api";
import { MAINTENANCE_KEY, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";
import { type Provider, providerOf, ready, useModels, useProviders, useRefresh } from "./api";

function AgentRows({
  agent,
  providers,
  label,
  modelLabel,
  busy,
  onSave,
}: {
  agent: Agent;
  providers: Provider[];
  label: string;
  modelLabel: string;
  busy: boolean;
  onSave: (profile: string | null) => void;
}) {
  const { t } = useTranslation();
  const locked = agent.source === "env";
  const [id, setId] = useState(agent.connected ? (providerOf(providers, agent.client)?.id ?? "") : "");
  const provider = providers.find((p) => p.id === id);
  const models = useModels(provider);
  const refresh = useRefresh();
  const current = agent.connected && provider?.client === agent.client ? agent.model : "";
  const options = models.data?.models ?? [];
  const shown =
    current && !options.some((m) => m.id === current)
      ? [{ id: current, label: current }, ...options]
      : options;
  return (
    <>
      <Row label={label} hint={locked ? t("keeper.env_locked") : undefined}>
        <select
          className="fld"
          aria-label={label}
          value={id}
          disabled={busy || locked}
          onChange={(e) => {
            setId(e.target.value);
            if (!e.target.value) onSave(null);
          }}
        >
          <option value="">{t("keeper.agent_none")}</option>
          {providers.filter(ready).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Row>
      {provider && (
        <Row label={modelLabel} hint={models.data?.source === "aliases" ? t("keeper.alias_hint") : undefined}>
          {models.isError ? (
            <span role="alert">{errorText(models.error, t("keeper.models_failed"))}</span>
          ) : (
            <select
              className="fld"
              aria-label={modelLabel}
              value={current}
              disabled={busy || locked || models.isPending}
              onChange={(e) => e.target.value && onSave(`${provider.client}:${e.target.value}`)}
            >
              <option value="">
                {models.isPending ? t("keeper.models_loading") : t("keeper.model_pick")}
              </option>
              {shown.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="chat-link"
            disabled={busy}
            onClick={() => void refresh.models(provider.id)}
          >
            {t("keeper.refresh")}
          </button>
        </Row>
      )}
    </>
  );
}

function account(t: TFunction, p: Provider) {
  const a = p.account;
  if (a.state === "signed_in")
    return a.label ? t("keeper.account.signed_in_as", { who: a.label }) : t("keeper.account.signed_in");
  if (a.state === "signed_out") return t("keeper.account.signed_out", { name: p.name });
  return t(`keeper.account.${a.state}`);
}

export function ConnectionRows({ connections }: { connections: Connections }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { key } = useConnections();
  const providers = useProviders(true);
  const refresh = useRefresh();
  const act = useMaintenanceActions();
  const save = useMutation({
    mutationFn: async (body: { slot: "linker" | "reviewer"; profile: string | null }) =>
      data(await api.PUT("/chat/agents", { body })),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      void qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
    },
  });
  const list = providers.data?.providers ?? [];
  const keeper = connections.agents.find((a) => a.slot === "linker");
  const reviewer = connections.agents.find((a) => a.slot === "reviewer");
  const error = save.error ?? act.change.error ?? providers.error;
  // the agent list comes from the service: until it answers there is nothing to choose from
  const loading = providers.isPending && <p className="muted">{t("chat.loading")}</p>;
  return (
    <>
      <h3>{t("keeper.h_connection")}</h3>
      {keeper &&
        (loading || (
          <AgentRows
            key={`linker/${keeper.client}:${keeper.model}/${list.length}`}
            agent={keeper}
            providers={list}
            label={t("keeper.agent")}
            modelLabel={t("keeper.model")}
            busy={save.isPending}
            onSave={(profile) => save.mutate({ slot: "linker", profile })}
          />
        ))}
      <Row label={t("keeper.independent")}>
        <Switch
          label={t("keeper.independent")}
          checked={connections.independent_review}
          disabled={act.change.isPending}
          onChange={(v) =>
            act.change.mutate(
              { independent_review: v },
              { onSuccess: () => qc.invalidateQueries({ queryKey: key }) },
            )
          }
        />
      </Row>
      {connections.independent_review &&
        reviewer &&
        (loading || (
          <AgentRows
            key={`reviewer/${reviewer.client}:${reviewer.model}/${list.length}`}
            agent={reviewer}
            providers={list}
            label={t("keeper.reviewer_agent")}
            modelLabel={t("keeper.reviewer_model")}
            busy={save.isPending}
            onSave={(profile) => save.mutate({ slot: "reviewer", profile })}
          />
        ))}
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      <h3>
        {t("keeper.h_providers")}{" "}
        <button type="button" className="chat-link" onClick={() => void refresh.providers()}>
          {t("keeper.refresh")}
        </button>
      </h3>
      {list.map((p) => (
        <Row key={p.id} label={p.name}>
          <span className="muted">{account(t, p)}</span>
        </Row>
      ))}
    </>
  );
}
