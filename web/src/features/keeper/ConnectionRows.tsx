// Подключение Хранителя по образцу настроек Orca: вверху одна строка «Катализ» — провайдер и модель из его списка,
// ниже карточки провайдеров с учётными записями. Выбор сохраняется сразу. Вторая модель — только при «Проверять
// другой моделью». Если служба не смогла запустить выбранную модель, выбор остаётся в поле, рядом — причина, ответ
// программы и «Повторить».
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  ListBox,
  ListBoxItem,
  Popover,
  Button as RacButton,
  Select,
  SelectValue,
} from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { ProviderMark } from "../../ui/ProviderMark";
import { type Agent, type Connections, useConnections } from "../chat/api";
import { MAINTENANCE_KEY, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";
import { type Provider, providerOf, usable, useModels, useProviders, useRefresh } from "./api";
import { ProviderCard } from "./ProviderCard";

const NONE = "none";

/** Выбор агента со значками провайдеров: значок перед именем и в поле, и в списке. */
function AgentPicker({
  label,
  value,
  providers,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  providers: Provider[];
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      aria-label={label}
      className="agentsel"
      value={value || NONE}
      isDisabled={disabled}
      onChange={(key) => onChange(key === NONE || key == null ? "" : String(key))}
    >
      <RacButton className="fld agentsel__btn">
        <SelectValue className="agentsel__value" />
        <Icon name="chev" size={10} className="agentsel__chev" />
      </RacButton>
      <Popover className="crymenu agentsel__menu" placement="bottom start" offset={4}>
        <ListBox className="crymenu__list">
          <ListBoxItem id={NONE} textValue={t("keeper.agent_none")} className="crymenu__item">
            <span className="crymenu__name">{t("keeper.agent_none")}</span>
          </ListBoxItem>
          {providers.map((p) => (
            <ListBoxItem key={p.id} id={p.id} textValue={p.name} className="crymenu__item">
              <ProviderMark id={p.id} size={20} />
              <span className="crymenu__name">{p.name}</span>
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}

/** Почему выбранная модель не сохранилась: причина по коду (переведена), что сказала программа, код выхода и
 * «Повторить». Выбор при этом остаётся в поле. */
function SaveFailure({
  error,
  model,
  busy,
  onRetry,
}: {
  error: unknown;
  model: string | null;
  busy: boolean;
  onRetry: (() => void) | null;
}) {
  const { t } = useTranslation();
  const problem = error instanceof ApiError ? error : null;
  const said = typeof problem?.extra.client_output === "string" ? problem.extra.client_output : null;
  const exit = typeof problem?.extra.exit_code === "number" ? problem.extra.exit_code : null;
  const cause =
    problem?.code?.startsWith("agent_") && problem.status !== 0
      ? problem.title
      : errorText(error, t("chat.offline"));
  return (
    <div className="keeper-set__fail" role="alert">
      <p>
        {model && <strong>{t("keeper.model_check_failed", { model })} </strong>}
        {cause}
      </p>
      {(said || exit !== null) && (
        <p className="keeper-set__said">
          {t("keeper.client_said")} {said && <code>{said}</code>}
          {exit !== null && ` (${t("keeper.exit_code", { code: exit })})`}
        </p>
      )}
      {onRetry && (
        <Button size="sm" variant="outline" isPending={busy} onPress={onRetry}>
          {t("keeper.retry")}
        </Button>
      )}
    </div>
  );
}

function AgentRow({
  agent,
  providers,
  label,
  agentLabel,
  modelLabel,
  busy,
  error,
  onSave,
}: {
  agent: Agent;
  providers: Provider[];
  label: string;
  agentLabel: string;
  modelLabel: string;
  busy: boolean;
  error: unknown;
  onSave: (profile: string | null) => void;
}) {
  const { t } = useTranslation();
  const locked = agent.source === "env";
  const [id, setId] = useState(agent.connected ? (providerOf(providers, agent.client)?.id ?? "") : "");
  // модель, которую выбрал человек: остаётся в поле, пока служба её проверяет, и после неудачной проверки
  const [chosen, setChosen] = useState("");
  const provider = providers.find((p) => p.id === id);
  const models = useModels(provider);
  const refresh = useRefresh();
  const current = agent.connected && provider?.client === agent.client ? agent.model : "";
  const options = models.data?.models ?? [];
  const value = chosen || current;
  const shown =
    value && !options.some((m) => m.id === value) ? [{ id: value, label: value }, ...options] : options;
  const save = (model: string) => {
    setChosen(model);
    if (provider) onSave(`${provider.client}:${model}`);
  };
  const chosenLabel = chosen ? (shown.find((m) => m.id === chosen)?.label ?? chosen) : null;
  return (
    <div className="settings__row keeper-set__pick">
      <span>
        {label}
        {locked && <small className="muted">{t("keeper.env_locked")}</small>}
      </span>
      <span className="settings__ctl">
        <AgentPicker
          label={agentLabel}
          value={id}
          disabled={busy || locked}
          providers={providers.filter((p) => usable(p) || p.id === id)}
          onChange={(next) => {
            setId(next);
            setChosen("");
            if (!next) onSave(null);
          }}
        />
        {provider &&
          (models.isError ? (
            <span role="alert">{errorText(models.error, t("keeper.models_failed"))}</span>
          ) : (
            <select
              className="fld"
              aria-label={modelLabel}
              aria-invalid={error && chosen ? true : undefined}
              value={value}
              disabled={busy || locked || models.isPending}
              onChange={(e) => e.target.value && save(e.target.value)}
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
      {!!error && (
        <SaveFailure
          error={error}
          model={chosenLabel}
          busy={busy}
          onRetry={chosen && provider ? () => save(chosen) : null}
        />
      )}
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
  // неудачное сохранение показывается в своей строке (AgentRow), рядом с полем
  const error = act.change.error ?? providers.error;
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
              error={save.variables?.slot === "linker" ? save.error : null}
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
              error={save.variables?.slot === "reviewer" ? save.error : null}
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
