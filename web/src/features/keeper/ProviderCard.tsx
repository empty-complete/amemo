// Провайдер по образцу настроек Orca: значок, имя, одна строка о том, что это. Под ним аккаунты строками: первым —
// вход самой программы на этом компьютере (у Claude — Claude Code, у OpenAI — Codex), затем ключи API владельца.
// Активный аккаунт отмечен; ключ не показывается, только его конец. Поля нового ключа появляются только после
// «Добавить аккаунт». Программа не установлена — одна строка «Не установлен».
import { Button } from "@heroui/react";
import type { TFunction } from "i18next";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { InfoTip } from "../../ui/InfoTip";
import { ProviderMark } from "../../ui/ProviderMark";
import { UsageFigure } from "../statusbar/UsageFigure";
import { type Account, type Provider, useAccounts } from "./api";

const plan = (p: string) => p.charAt(0).toUpperCase() + p.slice(1);

/** Строка входа программы: кто вошёл и тариф, или почему входа нет. */
function systemLine(t: TFunction, p: Provider) {
  const a = p.account;
  if (a.state === "signed_in") {
    const who = a.label ?? t("keeper.account.signed_in");
    return a.plan ? `${who} · ${plan(a.plan)}` : who;
  }
  // вход есть, но не тот, что будет у Каталиста: ключ из настроек Claude Code или ANTHROPIC_API_KEY службы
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
  canUse,
  action,
}: {
  provider: Provider;
  account: Account;
  name: string;
  line: string;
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
          {account.active && canUse && <span className="kacc__badge">{t("keeper.active")}</span>}
        </span>
        <span className="kacc__line">{line}</span>
      </span>
      <span className="kacc__acts">
        {account.kind === "system" && <UsageFigure provider={provider.id} />}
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
          <IconButton
            icon="cross"
            label={t("keeper.remove", { name })}
            isDisabled={busy}
            onPress={() => remove.mutate({ provider: provider.id, account: account.id })}
          />
        )}
      </span>
    </li>
  );
}

export function ProviderCard({ provider: p }: { provider: Provider }) {
  const { t } = useTranslation();
  const { login, choose, remove } = useAccounts();
  const [adding, setAdding] = useState(false);
  const head = useId();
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
  const canLogin = p.installed && !!p.login && p.account.state === "signed_out";
  const client = t(`keeper.client.${p.id}`, { defaultValue: p.name });
  return (
    <section className="kprov" aria-labelledby={head}>
      <div className="kprov__row">
        <ProviderMark id={p.id} />
        <span className="kprov__names">
          <h4 id={head}>{p.name}</h4>
          <span className="kprov__desc">
            {p.installed ? t(`keeper.desc.${p.id}`, { defaultValue: "" }) : t("keeper.account.missing")}
          </span>
        </span>
        {p.installed && p.api_keys && !adding && (
          <Button size="sm" variant="outline" className="kprov__addbtn" onPress={() => setAdding(true)}>
            {t("keeper.add_account")}
          </Button>
        )}
      </div>
      {p.installed && (
        <ul className="kprov__list" aria-label={t("keeper.accounts_of", { name: p.name })}>
          <AccountRow
            provider={p}
            account={system}
            name={t("keeper.system", { client })}
            line={systemLine(t, p)}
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
