// Строка провайдера по образцу Orca (Figma ProviderRow): значок провайдера, имя и одна строка пояснения, состояние
// входа и действия-значки — «Проверить вход» (или «Войти»), «Добавить аккаунт или ключ», «Ещё». Учётные записи —
// под «Ещё»: первая «Системный вход» (вход самой программы на этом компьютере, у Claude — подписка Claude Code), затем
// ключи API владельца. Активна одна запись; ключ не показывается, только его конец. На телефоне действия уходят в «Ещё»,
// состояние входа остаётся видно.
import { Button } from "@heroui/react";
import type { TFunction } from "i18next";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { ProviderMark } from "../../ui/ProviderMark";
import { type Account, type Provider, useAccounts, useRefresh } from "./api";

const plan = (p: string) => p.charAt(0).toUpperCase() + p.slice(1);

function systemLine(t: TFunction, p: Provider) {
  const a = p.account;
  if (a.state === "signed_in") {
    const who = a.label ?? t("keeper.account.signed_in");
    return a.plan ? `${who} · ${plan(a.plan)}` : who;
  }
  // вход есть, но не тот, что будет у Катализа: ключ из настроек Claude Code или ANTHROPIC_API_KEY службы
  if (a.state === "signed_out" && a.note) return t(`keeper.note.${a.note}`);
  return t(`keeper.account.${a.state}`);
}

function AddKey({ provider, onDone }: { provider: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { add } = useAccounts();
  const id = useId();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate(
      { provider, label: name.trim() || t("keeper.key_name_default"), key: key.trim() },
      { onSuccess: onDone },
    );
  };
  return (
    <form className="kprov__add" onSubmit={submit}>
      <label htmlFor={`${id}-name`}>{t("keeper.key_name")}</label>
      <input
        id={`${id}-name`}
        className="fld"
        value={name}
        maxLength={80}
        placeholder={t("keeper.key_name_default")}
        onChange={(e) => setName(e.target.value)}
      />
      <span className="settings__label">
        <label htmlFor={`${id}-key`}>{t("keeper.key")}</label>
        <InfoTip>{t("keeper.key_info")}</InfoTip>
      </span>
      <input
        id={`${id}-key`}
        className="fld"
        type="password"
        autoComplete="off"
        spellCheck={false}
        required
        minLength={8}
        maxLength={400}
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <span className="kprov__btns">
        <Button type="submit" size="sm" isPending={add.isPending} isDisabled={key.trim().length < 8}>
          {t("keeper.save")}
        </Button>
        <Button size="sm" variant="tertiary" onPress={onDone}>
          {t("keeper.cancel")}
        </Button>
      </span>
      {add.error && <p role="alert">{errorText(add.error, t("chat.offline"))}</p>}
    </form>
  );
}

function AccountRow({
  provider,
  account,
  name,
  line,
  info,
  canUse,
  action,
}: {
  provider: Provider;
  account: Account;
  name: string;
  line: string;
  info?: string;
  canUse: boolean;
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  const { choose, remove } = useAccounts();
  const busy = choose.isPending || remove.isPending;
  return (
    <li className="kacc" data-active={account.active || undefined}>
      <span className="kacc__main">
        <span className="kacc__name">
          {name}
          {info && <InfoTip>{info}</InfoTip>}
        </span>
        <span className="kacc__line">{line}</span>
      </span>
      <span className="kacc__acts">
        {account.active && canUse && <span className="kacc__badge">{t("keeper.active")}</span>}
        {action}
        {!account.active && canUse && (
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={busy}
            onPress={() => choose.mutate({ provider: provider.id, active: account.id })}
          >
            {t("keeper.use")}
          </Button>
        )}
        {account.kind === "api_key" && (
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("keeper.remove", { name })}
            isDisabled={busy}
            onPress={() => remove.mutate({ provider: provider.id, account: account.id })}
          >
            <Icon name="cross" size={14} />
          </Button>
        )}
      </span>
    </li>
  );
}

export function ProviderCard({ provider: p }: { provider: Provider }) {
  const { t } = useTranslation();
  const { login, choose, remove } = useAccounts();
  const refresh = useRefresh();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false);
  const head = useId();
  const listId = useId();
  const signedIn = p.account.state === "signed_in" || p.account.state === "api_key";
  const system = p.accounts.find((a) => a.kind === "system") ?? {
    id: "system",
    kind: "system" as const,
    label: null,
    hint: null,
    active: true,
  };
  const keys = p.accounts.filter((a) => a.kind === "api_key");
  const opened = login.data;
  const error = choose.error ?? remove.error ?? login.error;
  // the sign-in state: the program is missing, the system login, or the owner's keys when one of them is used
  const state = !p.installed
    ? t("keeper.account.missing")
    : keys.some((a) => a.active) && !signedIn
      ? t("keeper.keys", { count: keys.length })
      : systemLine(t, p);
  const canLogin = p.installed && !!p.login && p.account.state === "signed_out";
  const check = () => (canLogin ? login.mutate(p.id) : void refresh.providers());
  const canAdd = p.api_keys || canLogin;
  const add = () => {
    if (p.api_keys) {
      setAdding(true);
      setOpen(true);
    } else if (canLogin) login.mutate(p.id);
  };
  const checkLabel = canLogin ? t("keeper.login") : t("keeper.check");
  return (
    <section className="kprov" aria-labelledby={head}>
      <div className="kprov__row">
        <ProviderMark id={p.id} />
        <span className="kprov__names">
          <h4 id={head}>{p.name}</h4>
          <span className="kprov__desc">{t(`keeper.desc.${p.id}`, { defaultValue: p.name })}</span>
        </span>
        <span className="kprov__state">{state}</span>
        <span className="kprov__acts">
          <IconButton
            icon="refresh"
            label={checkLabel}
            className="kprov__wide"
            isDisabled={login.isPending}
            onPress={check}
          />
          <IconButton
            icon="plus"
            label={t("keeper.add_account")}
            className="kprov__wide"
            isDisabled={!canAdd}
            onPress={add}
          />
          <MenuTrigger>
            <IconButton icon="more" label={t("keeper.more")} aria-expanded={open || undefined} />
            <Popover className="crymenu" placement="bottom end" offset={4}>
              <Menu
                className="crymenu__list"
                aria-label={t("keeper.more")}
                onAction={(key) => {
                  if (key === "check") check();
                  if (key === "add") add();
                  if (key === "accounts") setOpen(!open);
                }}
                disabledKeys={canAdd ? [] : ["add"]}
              >
                <MenuItem id="check" className="crymenu__item">
                  {checkLabel}
                </MenuItem>
                <MenuItem id="add" className="crymenu__item">
                  {t("keeper.add_account")}
                </MenuItem>
                <MenuItem id="accounts" className="crymenu__item">
                  {open ? t("keeper.accounts_hide") : t("keeper.accounts_show")}
                </MenuItem>
              </Menu>
            </Popover>
          </MenuTrigger>
        </span>
      </div>
      {open && (
        <ul className="kprov__list" id={listId} aria-label={t("keeper.h_accounts")}>
          <AccountRow
            provider={p}
            account={system}
            name={t("keeper.system")}
            line={systemLine(t, p)}
            info={p.id === "claude" ? t("keeper.system_info") : undefined}
            canUse={signedIn || p.account.state === "unknown"}
            action={
              canLogin && (
                <Button
                  size="sm"
                  variant="outline"
                  isPending={login.isPending}
                  onPress={() => login.mutate(p.id)}
                >
                  {t("keeper.login")}
                </Button>
              )
            }
          />
          {keys.map((a) => (
            <AccountRow
              key={a.id}
              provider={p}
              account={a}
              name={a.label ?? t("keeper.key_name_default")}
              line={t("keeper.api_key", { hint: a.hint ?? "" })}
              canUse
            />
          ))}
        </ul>
      )}
      {adding && <AddKey provider={p.id} onDone={() => setAdding(false)} />}
      {opened && (
        <p className="kprov__note" role="status">
          {opened.opened ? (
            t("keeper.login_opened")
          ) : (
            <>
              {t("keeper.login_command")} <code>{opened.command}</code>
            </>
          )}
        </p>
      )}
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
    </section>
  );
}
