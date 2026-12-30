// «Новый ключ»: its name and the key itself. The service asks the provider first, so a key that does not fit is said
// here and the words stay.
import { Button } from "@heroui/react";
import { type KeyboardEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Row } from "../settings/Row";
import { say } from "../write/submitQueue";
import { type Provider, useAccounts } from "./api";
import { Typed } from "./Typed";

export function KeyWindow({
  provider,
  onClose,
  onAdded,
}: {
  provider: Provider;
  onClose: () => void;
  /** If the key changed who answers, restore the previous agent before taking the key away. */
  onAdded: (providers: Provider[]) => (() => Promise<void>) | undefined;
}) {
  const { t } = useTranslation();
  const { add, choose, remove } = useAccounts();
  const id = useId();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const wrong = add.error ? errorText(add.error, t("region.offline")) : "";
  const save = async () => {
    if (!key.trim() || add.isPending) return;
    const before = provider.accounts;
    const sent = { provider: provider.id, label: name.trim() || t("keeper.key.untitled"), key: key.trim() };
    const now = await add.mutateAsync(sent).catch(() => null);
    if (!now) return document.getElementById(id)?.focus();
    const restore = onAdded(now.providers);
    onClose();
    const added = now.providers
      .find((p) => p.id === provider.id)
      ?.accounts.find((a) => !before.some((b) => b.id === a.id));
    say("catalyst", t("keeper.key.answers"), t("keeper.undo"), async () => {
      await restore?.();
      const active = before.find((a) => a.active)?.id ?? "system";
      await choose.mutateAsync({ provider: provider.id, active });
      if (added) await remove.mutateAsync({ provider: provider.id, account: added.id });
    });
  };
  const enter = (e: KeyboardEvent) => {
    if (e.key === "Enter") void save();
  };
  return (
    <Typed
      title={t("keeper.key.new")}
      lost={!!(name || key) && t("keeper.typed")}
      busy={add.isPending}
      onClose={onClose}
      foot={(close) => (
        <>
          <Button size="sm" variant="outline" isDisabled={add.isPending} onPress={close}>
            {t("keeper.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            isDisabled={!key.trim()}
            isPending={add.isPending}
            onPress={() => void save()}
          >
            {t("keeper.save")}
          </Button>
        </>
      )}
    >
      <Row label={t("keeper.key.name")}>
        <input
          className="fld"
          aria-label={t("keeper.key.name")}
          placeholder={t("keeper.key.name_hint")}
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={enter}
        />
      </Row>
      <Row label={t("keeper.key.value")} info={t("keeper.key.info")} tone="warning">
        <input
          id={id}
          className="fld"
          type="password"
          autoComplete="off"
          aria-label={t("keeper.key.value")}
          aria-invalid={!!wrong || undefined}
          placeholder="sk-…"
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            if (add.error) add.reset();
          }}
          onKeyDown={enter}
        />
        {wrong && (
          <span className="fielderr" role="alert">
            {wrong}
          </span>
        )}
      </Row>
    </Typed>
  );
}
