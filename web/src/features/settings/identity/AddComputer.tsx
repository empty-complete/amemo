// «Добавить компьютер» in Settings, Profile (net-10; spec «Доступ», «Профиль: «Добавить компьютер»»): one link for every
// cloud crystal of this computer. The own service asks each server for a device invitation of this person (24 hours);
// a crystal without a connection goes into the link without a code and says «нет связи». The link is like a password:
// it stays only in this window, never in storage or a log. On the second computer it is pasted into «Подключить
// кристалл». A saved key (locked) asks «Пароль» before the link; a computer without the key (absent) has no button:
// the link is made where the key is.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { q } from "../../../api/queries";
import { Leaving } from "../../../ui/Leaving";
import { useCopy } from "../../../ui/useCopy";
import { Fault, Row } from "../Row";
import { type KeyState, keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";
import "./i18n/load";

const fetchLink = (password: string) =>
  withWindow("link", async (win) =>
    data(
      await api.POST("/identity/computers/link", {
        body: password ? { window: win, opener: { password } } : { window: win },
      }),
    ),
  );
type Made = Awaited<ReturnType<typeof fetchLink>>;

export function AddComputer({ keyState }: { keyState: KeyState }) {
  const { t } = useTranslation();
  const list = useQuery(q.crystals());
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const copy = useCopy(t("identity.copy_failed"));
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (copy.message === t("identity.link_copied")) setCopied(true);
  }, [copy.message, t]);
  // no cloud crystal here — no button: the link would be empty
  if (keyState !== "locked" || !list.data?.crystals.some((c) => c.remote)) return null;
  const make = async () => {
    setFailure("");
    setBusy(true);
    try {
      setMade(await fetchLink(password));
      setPassword("");
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const start = () => {
    setOpen(true);
    setMade(null);
    setFailure("");
    setCopied(false);
  };
  const close = () => {
    setOpen(false);
    setMade(null);
    setPassword("");
  };
  return (
    <>
      <Button size="sm" variant="ghost" onPress={start}>
        {t("identity.add")}
      </Button>
      <Leaving>
        {open && (
          <KeyDialog
            title={t("identity.add_title")}
            busy={busy}
            guard={made && !copied ? t("identity.lose_link") : password ? t("identity.lose_text") : undefined}
            onClose={close}
            actions={(cancel) =>
              !made ? (
                <>
                  <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy}>
                    {t("identity.cancel")}
                  </Button>
                  <Button size="sm" isPending={busy} isDisabled={!password} onPress={() => void make()}>
                    {t("identity.next")}
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" variant="ghost" onPress={cancel}>
                    {t("identity.done")}
                  </Button>
                  <Button
                    size="sm"
                    isDisabled={!made}
                    onPress={() => made && void copy.copy(made.link, t("identity.link_copied"))}
                  >
                    {t("identity.copy")}
                  </Button>
                </>
              )
            }
          >
            {!made && (
              <label>
                <span className="settings__label">{t("identity.password")}</span>
                <input
                  className="fld"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  disabled={busy}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}
            {failure && <Fault role="alert">{failure}</Fault>}
            {made && (
              <>
                <Row
                  label={t("identity.link")}
                  tone="warning"
                  info={t("identity.link_line", {
                    warning: t("identity.link_warning"),
                    page: t("identity.enter_have"),
                    tab: t("identity.link"),
                  })}
                >
                  <input
                    className="fld"
                    readOnly
                    aria-label={t("identity.add_title")}
                    value={made.link}
                    onFocus={(e) => e.target.select()}
                  />
                </Row>
                <ul className="keydlg__list">
                  {made.crystals.map((c) => (
                    <li key={c.crystal}>
                      {t(c.state === "ready" ? "identity.opens" : "identity.no_link", {
                        crystal: c.name ?? "",
                      })}
                    </li>
                  ))}
                </ul>
                <span role="status" className="muted">
                  {copy.message}
                </span>
              </>
            )}
          </KeyDialog>
        )}
      </Leaving>
    </>
  );
}
