// «Отозвать: Ноутбук» (net-6; spec «Отозвать»): access closes at once on every connected server, without the secret;
// with the password (locked) a cancel is signed as well. The result: per crystal «закрыто» or «ждёт связи», then
// «Пароль простой?» (the key was saved as a file) or «Ключ был открыт» (never saved) with «Новый ключ».
import { Button } from "@heroui/react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { InfoTip } from "../../../ui/InfoTip";
import { type Computer, type KeyState, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";

export type RevokeResult = {
  crystals: { crystal: string; name: string; state: "closed" | "waiting" | "unknown" }[];
  after: string;
};

export function RevokeComputer({
  computer,
  name,
  keyState,
  onClose,
  onNewKey,
}: {
  computer: Computer;
  name: string;
  keyState: KeyState;
  onClose: () => void;
  onNewKey: (stolen: boolean) => void;
}) {
  const { t } = useTranslation();
  const field = useId();
  const [password, setPassword] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<RevokeResult | null>(null);
  const locked = keyState === "locked";
  const revoke = async () => {
    setBusy(true);
    setFailure("");
    try {
      const body = (win: string) =>
        locked && password ? { window: win, opener: { password } } : { window: win };
      const out = await withWindow("revoke", async (win) =>
        data(
          await api.POST("/identity/computers/{key}/revoke", {
            params: { path: { key: computer.key } },
            body: body(win),
          }),
        ),
      );
      setDone(out as unknown as RevokeResult);
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    const stolen = done.after === "key_was_open";
    return (
      <KeyDialog
        title={t("identity.revoke_title", { name })}
        onClose={onClose}
        actions={
          <>
            <Button size="sm" variant="ghost" onPress={onClose}>
              {t("identity.done")}
            </Button>
            <Button size="sm" onPress={() => onNewKey(stolen)}>
              {t("identity.new_key")}
            </Button>
          </>
        }
      >
        <ul className="keydlg__list" role="status">
          {done.crystals.map((c) => (
            <li key={c.crystal}>
              {c.state === "closed"
                ? t("identity.closed_in", { crystal: c.name })
                : c.state === "unknown"
                  ? t("identity.close_there", { crystal: c.name })
                  : t("identity.waits_in", { crystal: c.name })}
            </li>
          ))}
          <li className="muted">{t("identity.rest")}</li>
        </ul>
        <p>{stolen ? t("identity.key_was_open") : t("identity.simple_password")}</p>
      </KeyDialog>
    );
  }
  return (
    <KeyDialog
      title={t("identity.revoke_title", { name })}
      guard={password ? t("identity.lose_text") : undefined}
      busy={busy}
      onClose={onClose}
      actions={(cancel) => (
        <>
          <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy}>
            {t("identity.cancel")}
          </Button>
          <Button size="sm" isPending={busy} onPress={() => void revoke()}>
            {t("identity.revoke")}
          </Button>
        </>
      )}
    >
      <p>{t("identity.revoke_line")}</p>
      {locked && (
        <>
          <div className="keydlg__line">
            <label htmlFor={field}>{t("identity.password")}</label>
            <InfoTip>{t("identity.revoke_locked")}</InfoTip>
          </div>
          <input
            id={field}
            className="fld"
            type="password"
            autoComplete="current-password"
            value={password}
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
          />
        </>
      )}
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </KeyDialog>
  );
}
