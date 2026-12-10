// Подключение Хранителя по образцу настроек Orca: вверху одна строка «Хранитель» — провайдер и модель из его списка,
// ниже карточки провайдеров с учётными записями. Выбор сохраняется сразу. Вторая модель — только при «Проверять
// другой моделью».
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { type Agent, type Connections, useConnections } from "../chat/api";
import { MAINTENANCE_KEY, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";
import { type Provider, providerOf, usable, useModels, useProviders, useRefresh } from "./api";
import { ProviderCard } from "./ProviderCard";

function AgentRow({
  agent,
  providers,
  label,
  agentLabel,
  modelLabel,
  busy,
  onSave,
}: {
  agent: Agent;
  providers: Provider[];
  label: string;
  agentLabel: string;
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
    <div className="settings__row keeper-set__pick">
      <span>
        {label}
        {locked && <small className="muted">{t("keeper.env_locked")}</small>}
      </span>
      <span className="settings__ctl">
        <select
          className="fld"
          aria-label={agentLabel}
          value={id}
          disabled={busy || locked}
          onChange={(e) => {
            setId(e.target.value);
            if (!e.target.value) onSave(null);
          }}
        >
          <option value="">{t("keeper.agent_none")}</option>
          {providers.filter(usable).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {provider &&
          (models.isError ? (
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
          ))}
        {models.data?.source === "aliases" && <InfoTip align="end">{t("keeper.alias_hint")}</InfoTip>}
        {provider && (
          <span title={t("keeper.refresh_models")}>
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={t("keeper.refresh_models")}
              isDisabled={busy}
              onPress={() => void refresh.models(provider.id)}
            >
              <Icon name="refresh" size={16} />
            </Button>
          </span>
        )}
      </span>
    </div>
  );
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
      <section className="kcard" aria-label={t("keeper.h_connection")}>
        {keeper &&
          (loading || (
            <AgentRow
              key={`linker/${keeper.client}:${keeper.model}/${list.length}`}
              agent={keeper}
              providers={list}
              label={t("keeper.pick")}
              agentLabel={t("keeper.agent")}
              modelLabel={t("keeper.model")}
              busy={save.isPending}
              onSave={(profile) => save.mutate({ slot: "linker", profile })}
            />
          ))}
        <Row label={t("keeper.independent")} info={t("keeper.independent_info")}>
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
            <AgentRow
              key={`reviewer/${reviewer.client}:${reviewer.model}/${list.length}`}
              agent={reviewer}
              providers={list}
              label={t("keeper.reviewer_agent")}
              agentLabel={t("keeper.reviewer_agent")}
              modelLabel={t("keeper.reviewer_model")}
              busy={save.isPending}
              onSave={(profile) => save.mutate({ slot: "reviewer", profile })}
            />
          ))}
        {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      </section>
      <div className="keeper-set__head">
        <h3 className="settings__sub">{t("keeper.h_accounts")}</h3>
        <span title={t("keeper.refresh")}>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("keeper.refresh")}
            onPress={() => void refresh.providers()}
          >
            <Icon name="refresh" size={16} />
          </Button>
        </span>
      </div>
      {list.map((p) => (
        <ProviderCard key={p.id} provider={p} />
      ))}
    </>
  );
}
