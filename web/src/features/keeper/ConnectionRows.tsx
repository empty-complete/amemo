// «Настройки → Каталист» по образцу настроек Orca. Вверху «Агент и модель»: провайдер, модель с точной версией и
// усилие. Ниже «Проверка»: переключатель второй модели и, если он включён, её провайдер, модель и усилие. Затем
// провайдеры с аккаунтами (ProviderCard). Выбор сохраняется сразу. Если служба не смогла запустить модель, выбор
// остаётся в поле, рядом — причина, ответ программы и «Повторить».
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
import { formatDate } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { ProviderMark } from "../../ui/ProviderMark";
import { Select as AppSelect } from "../../ui/Select";
import { type Agent, type Connections, useConnections } from "../chat/api";
import { MAINTENANCE_KEY, useMaintenanceActions } from "../maintenance/api";
import { Row, Switch } from "../settings/Row";
import { intoView } from "../settings/turn";
import { type Model, type Provider, providerOf, usable, useModels, useProviders, useRefresh } from "./api";
import { ProviderCard } from "./ProviderCard";

const NONE = "none";
const DEFAULT = "default";

type Save = { profile: string | null; effort: string | null };

/** Отказы программы агента, у которых слова уже есть среди причин фоновой работы (maintenance.reason). Свой 401
 * auth_required службы — о входе в amemo, не о программе. */
const PROGRAM = new Set(["auth_required", "executor_missing", "models_unavailable", "model_unresolved"]);

function programError(e: unknown, t: (key: string) => string, offline: string): string {
  if (e instanceof ApiError && e.status !== 401 && e.code && PROGRAM.has(e.code))
    return t(`maintenance.reason.${e.code}`);
  return errorText(e, offline);
}

/** Выбор провайдера со значками: значок перед именем и в поле, и в списке. */
function ProviderPicker({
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
        <Icon name="down" size={16} className="agentsel__chev" />
      </RacButton>
      <Popover className="crymenu agentsel__menu" placement="bottom start" offset={4}>
        <ListBox className="crymenu__list">
          <ListBoxItem id={NONE} textValue={t("keeper.agent_none")} className="crymenu__item">
            {({ isSelected }) => (
              <>
                <span className="crymenu__name">{t("keeper.agent_none")}</span>
                {isSelected && <Icon name="tick" />}
              </>
            )}
          </ListBoxItem>
          {providers.map((p) => (
            <ListBoxItem key={p.id} id={p.id} textValue={p.name} className="crymenu__item">
              {({ isSelected }) => (
                <>
                  <ProviderMark id={p.id} size={20} />
                  <span className="crymenu__name">{p.name}</span>
                  {isSelected && <Icon name="tick" />}
                </>
              )}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}

/** Выбор модели: имя, точная версия и псевдонимы, которые сейчас указывают на эту модель. */
function ModelPicker({
  label,
  value,
  models,
  pending,
  disabled,
  invalid,
  onChange,
}: {
  label: string;
  value: string;
  models: Model[];
  pending: boolean;
  disabled: boolean;
  invalid: boolean;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      aria-label={label}
      className="agentsel"
      value={value || null}
      placeholder={pending ? t("keeper.models_loading") : t("keeper.model_pick")}
      isDisabled={disabled || pending}
      isInvalid={invalid || undefined}
      onChange={(key) => key != null && onChange(String(key))}
    >
      <RacButton className="fld agentsel__btn">
        <SelectValue className="agentsel__value">
          {({ selectedText, isPlaceholder, defaultChildren }) =>
            isPlaceholder ? (
              defaultChildren
            ) : (
              <>
                <span className="crymenu__name">{selectedText}</span>
                <code className="modelsel__id">{value}</code>
              </>
            )
          }
        </SelectValue>
        <Icon name="down" size={16} className="agentsel__chev" />
      </RacButton>
      <Popover className="crymenu agentsel__menu modelsel__menu" placement="bottom start" offset={4}>
        <ListBox className="crymenu__list">
          {models.map((m) => (
            <ListBoxItem key={m.id} id={m.id} textValue={m.label} className="crymenu__item modelsel__item">
              {({ isSelected }) => (
                <>
                  <span className="crymenu__name">{m.label}</span>
                  {m.aliases.includes("default") && (
                    <span className="modelsel__default">{t("keeper.model_default")}</span>
                  )}
                  <code className="modelsel__id">{m.id}</code>
                  {isSelected && <Icon name="tick" />}
                </>
              )}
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
      : programError(error, t, t("chat.offline"));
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

/** Провайдер, модель и усилие одного слота: три строки настройки. */
function AgentRows({
  agent,
  providers,
  labels,
  busy,
  error,
  onSave,
}: {
  agent: Agent;
  providers: Provider[];
  labels: { provider: string; model: string; effort: string };
  busy: boolean;
  error: unknown;
  onSave: (save: Save) => void;
}) {
  const { t, i18n } = useTranslation();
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
  const shown: Model[] =
    value && !options.some((m) => m.id === value)
      ? [{ id: value, label: value, exact: true, aliases: [], efforts: [], default_effort: null }, ...options]
      : options;
  const model = shown.find((m) => m.id === value);
  const effort = value === current ? (agent.effort ?? "") : "";
  const save = (next: string, level: string | null) => {
    setChosen(next);
    if (provider) onSave({ profile: `${provider.client}:${next}`, effort: level });
  };
  const level = (e: string) => t(`keeper.effort_level.${e}`, { defaultValue: e });
  const fallback = model?.default_effort
    ? t("keeper.effort_default_is", { level: level(model.default_effort) })
    : t("keeper.effort_default");
  return (
    <>
      <Row label={labels.provider} hint={locked ? t("keeper.env_locked") : undefined}>
        <ProviderPicker
          label={labels.provider}
          value={id}
          disabled={busy || locked}
          providers={providers.filter((p) => usable(p) || p.id === id)}
          onChange={(next) => {
            setId(next);
            setChosen("");
            if (!next) onSave({ profile: null, effort: null });
          }}
        />
      </Row>
      {provider && (
        <div className="settings__row">
          <span className="settings__label">{labels.model}</span>
          <span className="settings__ctl">
            {models.isError ? (
              <span role="alert">{programError(models.error, t, t("keeper.models_failed"))}</span>
            ) : (
              <ModelPicker
                label={labels.model}
                value={value}
                models={shown}
                pending={models.isPending}
                disabled={busy || locked}
                invalid={!!error && !!chosen}
                onChange={(next) => save(next, null)}
              />
            )}
            <IconButton
              icon="refresh"
              label={t("keeper.refresh_models")}
              isDisabled={busy}
              onPress={() => void refresh.models(provider)}
            />
          </span>
          {models.data?.stale && (
            <small className="muted keeper-set__stale">
              {t("keeper.models_stale", {
                date: models.data.checked ? formatDate(models.data.checked, i18n.language) : "",
              })}
            </small>
          )}
        </div>
      )}
      {provider && model && model.efforts.length > 0 && (
        <Row label={labels.effort}>
          <AppSelect
            label={labels.effort}
            value={effort || DEFAULT}
            disabled={busy || locked || !current}
            onChange={(next) => save(value, next === DEFAULT ? null : next)}
          >
            <option value={DEFAULT}>{fallback}</option>
            {model.efforts.map((e) => (
              <option key={e} value={e}>
                {level(e)}
              </option>
            ))}
          </AppSelect>
        </Row>
      )}
      {!!error && (
        <SaveFailure
          error={error}
          model={chosen ? (shown.find((m) => m.id === chosen)?.label ?? chosen) : null}
          busy={busy}
          onRetry={chosen && provider ? () => save(chosen, null) : null}
        />
      )}
    </>
  );
}

export function ConnectionRows({ connections, accounts }: { connections: Connections; accounts?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { key } = useConnections();
  const providers = useProviders(true);
  const refresh = useRefresh();
  const act = useMaintenanceActions();
  const save = useMutation({
    mutationFn: async (body: { slot: "linker" | "reviewer" } & Save) =>
      data(await api.PUT("/chat/agents", { body })),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      void qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
    },
  });
  const list = providers.data?.providers ?? [];
  const keeper = connections.agents.find((a) => a.slot === "linker");
  const reviewer = connections.agents.find((a) => a.slot === "reviewer");
  // неудачное сохранение показывается у своих строк (AgentRows), рядом с полем
  const error = act.change.error ?? providers.error;
  // the provider list comes from the service: until it answers there is nothing to choose from
  const loading = providers.isPending && <p className="muted">{t("chat.loading")}</p>;
  const rows = (agent: Agent, slot: "linker" | "reviewer") =>
    loading || (
      <AgentRows
        key={`${slot}/${agent.client}:${agent.model}:${agent.effort ?? ""}/${list.map((p) => p.client).join()}`}
        agent={agent}
        providers={list}
        labels={
          slot === "linker"
            ? { provider: t("keeper.provider"), model: t("keeper.model"), effort: t("keeper.effort") }
            : {
                provider: t("keeper.reviewer_provider"),
                model: t("keeper.reviewer_model"),
                effort: t("keeper.reviewer_effort"),
              }
        }
        busy={save.isPending}
        error={save.variables?.slot === slot ? save.error : null}
        onSave={(body) => save.mutate({ slot, ...body })}
      />
    );
  return (
    <>
      <section className="kcard" aria-labelledby="keeper-pick">
        <h3 id="keeper-pick" className="settings__sub">
          {t("keeper.pick")}
        </h3>
        {keeper && rows(keeper, "linker")}
      </section>
      <section className="kcard" aria-labelledby="keeper-check">
        <h3 id="keeper-check" className="settings__sub">
          {t("keeper.h_check")}
        </h3>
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
        {connections.independent_review && reviewer && rows(reviewer, "reviewer")}
        {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      </section>
      <div className="keeper-set__head" ref={accounts ? intoView : undefined}>
        <h3 className="settings__sub">{t("keeper.h_accounts")}</h3>
        <IconButton icon="refresh" label={t("keeper.refresh")} onPress={() => void refresh.providers()} />
      </div>
      {list.map((p) => (
        <ProviderCard key={p.id} provider={p} />
      ))}
    </>
  );
}
