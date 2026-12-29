// Access closes on each connected server. Keep the places still open until the person presses «Готово».
import { Button } from "@heroui/react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { InfoTip } from "../../../ui/InfoTip";
import { Leaving } from "../../../ui/Leaving";
import { type Computer, type Identity, type KeyState, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";
import { NewKey } from "./NewKey";

export type RevokeResult = {
  crystals: { crystal: string; name: string; state: "closed" | "waiting" | "unknown" }[];
  after: string;
};

export function RevokeComputer({
  computer,
  name,
  keyState,
  onClose,
  onRenewed,
}: {
  computer: Computer;
  name: string;
  keyState: KeyState;
  onClose: () => void;
  onRenewed: (next: Identity | null) => void;
}) {
  const { t } = useTranslation();
  const field = useId();
  const [password, setPassword] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<RevokeResult | null>(null);
  const [renew, setRenew] = useState<"ask" | "done">();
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
      setPassword("");
      setDone(out as unknown as RevokeResult);
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    const stolen = done.after === "key_was_open";
    const open = done.crystals.filter((c) => c.state !== "closed");
    return (
      <>
        <KeyDialog
          title={t("identity.revoked", { name })}
          busy={open.length > 0}
          onClose={onClose}
          actions={
            <Button size="sm" variant="outline" onPress={onClose}>
              {t("identity.done")}
            </Button>
          }
        >
          {open.length > 0 && (
            <ul className="keydlg__list" role="status">
              {open.map((c) => (
                <li key={c.crystal}>
                  {t(c.state === "unknown" ? "identity.close_there" : "identity.close_later", {
                    crystal: c.name,
                  })}
                </li>
              ))}
            </ul>
          )}
          {renew !== "done" && (
            <div className="keycomp__code">
              {stolen && <span>{t("identity.key_was_open")}</span>}
              <Button size="sm" variant="outline" onPress={() => setRenew("ask")}>
                {t("identity.new_key")}
              </Button>
            </div>
          )}
        </KeyDialog>
        <Leaving>
          {renew === "ask" && (
            <NewKey
              stolen={stolen}
              unsaved={keyState === "open"}
              onClose={() => setRenew(undefined)}
              onDone={(next) => {
                setRenew("done");
                onRenewed(next);
              }}
            />
          )}
        </Leaving>
      </>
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
          <Button size="sm" variant="danger" isPending={busy} onPress={() => void revoke()}>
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
