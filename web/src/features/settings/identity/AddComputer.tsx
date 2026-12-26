// «Добавить компьютер» in Settings, Profile (net-10; spec «Доступ», «Профиль: «Добавить компьютер»»): one link for every
// cloud crystal of this computer. The own service asks each server for a device invitation of this person (24 hours);
// a crystal without a connection goes into the link without a code and says «нет связи». The link is like a password:
// it stays only in this window, never in storage or a log. On the second computer it is pasted into «Подключить
// кристалл».
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { q } from "../../../api/queries";
import { useCopy } from "../../../ui/useCopy";
import { KeyDialog } from "./KeyDialog";
import "./i18n/load";

const fetchLink = async () => data(await api.POST("/identity/computers/link"));
type Made = Awaited<ReturnType<typeof fetchLink>>;

export function AddComputer() {
  const { t } = useTranslation();
  const list = useQuery(q.crystals());
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const copy = useCopy(t("identity.copy_failed"));
  // no cloud crystal here — no button: the link would be empty
  if (!list.data?.crystals.some((c) => c.remote)) return null;
  const make = async () => {
    setOpen(true);
    setMade(null);
    setFailure("");
    setBusy(true);
    try {
      setMade(await fetchLink());
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="ghost" onPress={() => void make()}>
        {t("identity.add")}
      </Button>
      {open && (
        <KeyDialog
          title={t("identity.add_title")}
          busy={busy}
          onClose={() => {
            setOpen(false);
            setMade(null);
          }}
          actions={
            <>
              <Button size="sm" variant="ghost" onPress={() => setOpen(false)}>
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
          }
        >
          {busy && <p className="muted">…</p>}
          {failure && (
            <p className="fielderr" role="alert">
              {failure}
            </p>
          )}
          {made && (
            <>
              <input
                className="fld"
                readOnly
                aria-label={t("identity.add_title")}
                value={made.link}
                onFocus={(e) => e.target.select()}
              />
              <p>{t("identity.link_line")}</p>
              <ul className="keydlg__list">
                {made.crystals.map((c) => (
                  <li key={c.crystal}>
                    {c.state === "ready" ? c.name : t("identity.no_link", { crystal: c.name ?? "" })}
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
    </>
  );
}
