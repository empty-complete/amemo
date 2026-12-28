// «Компьютеры» in Settings, Profile (net-6; spec 2026-12-24-amemo-person-keys-design, «Строка «Компьютеры»»): one row
// per computer key of this person — this one, the others with «Отозвать», «Ноутбук ваш?» with «Да» and «Нет», revoked
// ones. It replaces «Мои устройства» of «Команда»: there a link says where the computers are now.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { dayText } from "../../../ui/format";
import { Icon } from "../../../ui/icons";
import { Fault, Group, Item } from "../Row";
import { AddComputer } from "./AddComputer";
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
  if (!rows.length) return <AddComputer keyState={me.key?.state ?? "none"} />;
  const date = (at?: string | null) => {
    const d = at ? new Date(at) : null;
    return d && !Number.isNaN(d.getTime()) ? dayText(d, i18n.language) : "";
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
  const since = (c: Computer) => {
    if (c.state === "revoked") return t("identity.revoked_at", { date: date(c.revoked) });
    if (c.state === "closed") return t("identity.closed");
    if (c.waits_for) return t("identity.waits_for", { name: name(c), other: c.waits_for });
    return c.since ? t("identity.since", { date: date(c.since) }) : undefined;
  };
  return (
    <Group short title={t("identity.computers")} action={<AddComputer keyState={me.key?.state ?? "none"} />}>
      <ul className="setlist" aria-label={t("identity.computers")}>
        {rows.map((c) => (
          <Item
            key={c.key}
            mark={<Icon name="device" />}
            name={
              c.state === "ask"
                ? t("identity.is_yours", { name: name(c) })
                : c.this
                  ? t("identity.this_device")
                  : name(c)
            }
            state={c.state === "ask" ? undefined : since(c)}
            done={c.this && !c.waits_for ? t("identity.here") : undefined}
            action={
              c.waiting?.length ? (
                <Button size="sm" variant="outline" isPending={busy === c.key} onPress={() => void retry(c)}>
                  {t("identity.retry")}
                </Button>
              ) : c.state === "other" || c.state === "closed" ? (
                <Button size="sm" variant="outline" onPress={() => setRevoking(c)}>
                  {t("identity.revoke")}
                </Button>
              ) : null
            }
          >
            {c.state === "ask" ? (
              <div className="keycomp__code">
                {code(c)}
                <Button size="sm" variant="ghost" onPress={() => setRevoking(c)}>
                  {t("identity.no")}
                </Button>
                <Button size="sm" isPending={busy === c.key} onPress={() => void yes(c)}>
                  {t("identity.allow")}
                </Button>
              </div>
            ) : c.waits_for ? (
              code(c)
            ) : c.waiting?.length ? (
              c.waiting.map((crystal) => (
                <span key={crystal} className="muted">
                  {t("identity.offline", { crystal })}
                </span>
              ))
            ) : null}
          </Item>
        ))}
      </ul>
      {failure && !asking && <Fault role="alert">{failure}</Fault>}
      {asking && (
        <KeyDialog
          title={t("identity.is_yours", { name: name(asking) })}
          guard={password ? t("identity.lose_text") : undefined}
          busy={busy !== ""}
          onClose={() => setAsking(null)}
          actions={(cancel) => (
            <>
              <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy !== ""}>
                {t("identity.cancel")}
              </Button>
              <Button
                size="sm"
                isPending={busy !== ""}
                isDisabled={!password}
                onPress={() => void yes(asking, password)}
              >
                {t("identity.allow")}
              </Button>
            </>
          )}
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
    </Group>
  );
}
