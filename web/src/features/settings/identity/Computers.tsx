// «Компьютеры» in Settings, Profile (net-6; spec 2026-12-24-amemo-person-keys-design, «Строка «Компьютеры»»): one row
// per computer key — this one, the others with «Отозвать», a new one with its code and revoked ones.
// «Мои устройства» of a cloud crystal name only what opens that crystal.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { dayText } from "../../../ui/format";
import { Icon } from "../../../ui/icons";
import { Leaving } from "../../../ui/Leaving";
import { MovingRows, shortOrder } from "../../../ui/motion/RowsMove";
import { Fault, Group, Item } from "../Row";
import { AddComputer } from "./AddComputer";
import { type Computer, type Identity, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";
import type { RevokeResult } from "./RevokeComputer";

export const computerName = (c: Computer) => c.label || c.key.slice(0, 4);

export function Computers({
  me,
  onChange,
  onRevoke,
}: {
  me: Identity;
  /** the Profile changed: read GET /identity again */
  onChange: () => void;
  onRevoke: (computer: Computer) => void;
}) {
  const { t, i18n } = useTranslation();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");
  // «Впустить» with a saved key (locked): the password signs the statement, as in «Отозвать»
  const [asking, setAsking] = useState<Computer | null>(null);
  const [password, setPassword] = useState("");
  const close = () => {
    setPassword("");
    setAsking(null);
  };
  const rows = me.computers ?? [];
  if (!rows.length) return <AddComputer keyState={me.key?.state ?? "none"} />;
  const date = (at?: string | null) => {
    const d = at ? new Date(at) : null;
    return d && !Number.isNaN(d.getTime()) ? dayText(d, i18n.language) : "";
  };
  // the name is whatever that computer called itself: only the same code on both screens shows it is one's own
  const question = (c: Computer) => {
    const clean = computerName(c)
      .replace(/[\p{Quotation_Mark}\p{Cf}]/gu, "")
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim();
    const chars = Array.from(clean || c.key.slice(0, 4));
    const name = chars.length > 40 ? `${chars.slice(0, 39).join("")}…` : chars.join("");
    return (
      <>
        {t("identity.is_yours", { name })}{" "}
        <span className="keycomp__shown">
          <code dir="ltr">{c.shown}</code>?
        </span>
      </>
    );
  };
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
      close();
      onChange();
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy("");
    }
  };
  // «Повторить» also covers a refusal by a reachable server. A crystal in brief has no background exchange.
  // No password: a cancel signed before goes with it.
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
    if (c.state === "revoked" || c.state === "closed") {
      const revoked = c.state === "revoked" && t("identity.revoked_at", { date: date(c.revoked) });
      if (!c.waiting?.length) return revoked || t("identity.closed");
      const pending = t("identity.offline", { crystals: c.waiting.join(", ") });
      return revoked ? `${revoked} · ${pending}` : pending;
    }
    if (c.waits_for) return t("identity.waits_for", { name: computerName(c), other: c.waits_for });
    return c.since ? t("identity.since", { date: date(c.since) }) : undefined;
  };
  return (
    <Group short title={t("identity.computers")} action={<AddComputer keyState={me.key?.state ?? "none"} />}>
      <MovingRows
        className="setlist keycomp"
        aria-label={t("identity.computers")}
        order={shortOrder(rows, (c) => c.key)}
      >
        {rows.map((c) => (
          <Item
            key={c.key}
            mark={<Icon name="device" />}
            name={c.state === "ask" ? question(c) : c.this ? t("identity.this_device") : computerName(c)}
            state={c.state === "ask" ? undefined : since(c)}
            done={c.this && !c.waits_for ? t("identity.here") : undefined}
            action={
              c.waiting?.length ? (
                <Button size="sm" variant="outline" isPending={busy === c.key} onPress={() => void retry(c)}>
                  {t("identity.retry")}
                </Button>
              ) : c.state === "other" || c.state === "closed" ? (
                <Button size="sm" variant="outline" onPress={() => onRevoke(c)}>
                  {t("identity.revoke")}
                </Button>
              ) : null
            }
          >
            {c.state === "ask" ? (
              <div className="settings__ctl keycomp__ask">
                <Button size="sm" variant="ghost" onPress={() => onRevoke(c)}>
                  {t("identity.no")}
                </Button>
                <Button size="sm" isPending={busy === c.key} onPress={() => void yes(c)}>
                  {t("identity.allow")}
                </Button>
              </div>
            ) : c.waits_for ? (
              <code className="keycomp__shown">{c.shown}</code>
            ) : null}
          </Item>
        ))}
      </MovingRows>
      {failure && !asking && <Fault role="alert">{failure}</Fault>}
      <Leaving>
        {asking && (
          <KeyDialog
            title={question(asking)}
            guard={password ? t("identity.lose_text") : undefined}
            busy={busy !== ""}
            onClose={close}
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
      </Leaving>
    </Group>
  );
}
