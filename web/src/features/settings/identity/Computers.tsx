// «Компьютеры» in Settings, Profile (net-6; spec 2026-12-24-amemo-person-keys-design, «Строка «Компьютеры»»): one row
// per computer key of this person — this one, the others with «Отозвать», «Ноутбук ваш?» with «Да» and «Нет», revoked
// ones. It replaces «Мои устройства» of «Команда»: there a link says where the computers are now.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { type Computer, type Identity, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";
import { RevokeComputer, type RevokeResult } from "./RevokeComputer";

export function Computers({
  me,
  onChange,
  onNewKey,
}: {
  me: Identity;
  /** the Profile changed: read GET /identity again */
  onChange: () => void;
  /** «Новый ключ» from the result of «Отозвать»; stolen — the key lay open on that computer */
  onNewKey: (stolen: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [revoking, setRevoking] = useState<Computer | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");
  // «Да» with a saved key (locked): the password signs the statement, as in «Отозвать»
  const [asking, setAsking] = useState<Computer | null>(null);
  const [password, setPassword] = useState("");
  const rows = me.computers ?? [];
  if (rows.length === 0) return null;
  const date = (at?: string | null) => {
    const d = at ? new Date(at) : null;
    return d && !Number.isNaN(d.getTime())
      ? new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" }).format(d)
      : "";
  };
  const name = (c: Computer) => c.label || c.key.slice(0, 4);
  // the name is whatever that computer called itself: only the same code on both screens shows it is one's own
  const code = (c: Computer) => (
    <span className="keycomp__code">
      <code>{c.shown}</code>
      <span className="muted">{t("identity.compare")}</span>
    </span>
  );
  const yes = async (c: Computer, pass?: string) => {
    if (pass === undefined && me.key?.state === "locked") {
      setPassword("");
      setAsking(c);
      return;
    }
    setBusy(c.key);
    setFailure("");
    try {
      await withWindow("mine", async (win) =>
        data(
          await api.POST("/identity/computers/{key}/mine", {
            params: { path: { key: c.key } },
            body: pass ? { window: win, yes: true, opener: { password: pass } } : { window: win, yes: true },
          }),
        ),
      );
      setAsking(null);
      onChange();
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy("");
    }
  };
  // «Повторить»: the closing that met no connection goes again (a crystal in brief has no exchange that would repeat
  // it). No password: a cancel signed before goes with it
  const retry = async (c: Computer) => {
    setBusy(c.key);
    setFailure("");
    try {
      const out = await withWindow("revoke", async (win) =>
        data(
          await api.POST("/identity/computers/{key}/revoke", {
            params: { path: { key: c.key } },
            body: { window: win },
          }),
        ),
      );
      const there = (out as unknown as RevokeResult).crystals.filter((x) => x.state === "unknown");
      setFailure(there.map((x) => t("identity.close_there", { crystal: x.name })).join(" · "));
      onChange();
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy("");
    }
  };
  const line = (c: Computer) => {
    switch (c.state) {
      case "this":
        // «Да» was said here: the computer with the key answers «ваш?»
        if (c.waits_for) return t("identity.waits_for", { name: name(c), other: c.waits_for });
        return t("identity.this_one", { name: name(c), date: date(c.since) });
      case "ask":
        return t("identity.is_yours", { name: name(c) });
      case "revoked":
        return `${name(c)} · ${t("identity.revoked_at", { date: date(c.revoked) })}`;
      case "closed":
        return `${name(c)} · ${t("identity.closed")}`;
      default:
        return t("identity.other", { name: name(c), date: date(c.since) });
    }
  };
  return (
    <div className="settings__row settings__row--flush settings__row--computers">
      <span>
        <span className="settings__label">{t("identity.computers")}</span>
      </span>
      <ul className="settings__ctl keycomp" aria-label={t("identity.computers")}>
        {rows.map((c) => (
          <li key={c.key} className="keycomp__row" data-state={c.state}>
            <span className="keycomp__name">{line(c)}</span>
            {(c.state === "ask" || c.waits_for) && code(c)}
            {(c.waiting ?? []).map((crystal) => (
              <span key={crystal} className="muted keycomp__wait">
                {t("identity.offline", { crystal })}
              </span>
            ))}
            {(c.waiting ?? []).length > 0 && (
              <Button size="sm" variant="ghost" isPending={busy === c.key} onPress={() => void retry(c)}>
                {t("identity.retry")}
              </Button>
            )}
            {c.state === "other" && (
              <Button size="sm" variant="ghost" onPress={() => setRevoking(c)}>
                {t("identity.revoke")}
              </Button>
            )}
            {c.state === "closed" && (c.waiting ?? []).length === 0 && (
              <Button size="sm" variant="ghost" onPress={() => setRevoking(c)}>
                {t("identity.revoke")}
              </Button>
            )}
            {c.state === "ask" && (
              <>
                <Button size="sm" isPending={busy === c.key} onPress={() => void yes(c)}>
                  {t("identity.yes")}
                </Button>
                <Button size="sm" variant="ghost" onPress={() => setRevoking(c)}>
                  {t("identity.no")}
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {failure && !asking && (
        <span className="fielderr" role="alert">
          {failure}
        </span>
      )}
      {asking && (
        <KeyDialog
          title={t("identity.is_yours", { name: name(asking) })}
          busy={busy !== ""}
          onClose={() => setAsking(null)}
          actions={
            <>
              <Button size="sm" variant="ghost" onPress={() => setAsking(null)} isDisabled={busy !== ""}>
                {t("identity.cancel")}
              </Button>
              <Button
                size="sm"
                isPending={busy !== ""}
                isDisabled={!password}
                onPress={() => void yes(asking, password)}
              >
                {t("identity.yes")}
              </Button>
            </>
          }
        >
          {code(asking)}
          <label>
            <span className="settings__label">{t("identity.password")}</span>
            <input
              className="fld"
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={busy !== ""}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {failure && (
            <p className="fielderr" role="alert">
              {failure}
            </p>
          )}
        </KeyDialog>
      )}
      {revoking && (
        <RevokeComputer
          computer={revoking}
          name={name(revoking)}
          keyState={me.key?.state ?? "none"}
          onClose={() => {
            setRevoking(null);
            onChange();
          }}
          onNewKey={(stolen) => {
            setRevoking(null);
            onNewKey(stolen);
          }}
        />
      )}
    </div>
  );
}
