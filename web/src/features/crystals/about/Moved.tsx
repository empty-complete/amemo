// «Кристалл переехал» (net-17, spec «Кристаллы»): the owner signs the new address of a cloud crystal; every amemo
// checks the statement by the owner's id it remembered and shows one row with «Перейти». Nothing moves by itself:
// «Перейти» opens the connect window on the new address, and the old token never goes there.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { aboutApi, refreshTeam } from "../../../api/queries/team";
import { useCopy } from "../../../ui/useCopy";
import { IDENTITY, keyError, withWindow } from "../../settings/identity/api";
import "./i18n/load";
import "../../settings/identity/i18n/load";
import "./about.css";

/** A member pastes the new address the owner sent, or the text under «Заявление»: the statement is checked here; a
 * checked one goes to «Перейти». */
export function MovedLook({ crystal, onFound }: { crystal: string; onFound: (url: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  if (!open)
    return (
      <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
        {t("about.new_address")}
      </Button>
    );
  const look = async () => {
    setBusy(true);
    setFailure("");
    try {
      const found = (await aboutApi.moved(crystal, url.trim())) as { url?: string } | null;
      refreshTeam(qc);
      if (found?.url) onFound(found.url);
      else setFailure(t("error.code.bad_signature"));
    } catch (e) {
      setFailure(errorText(e, t("about.no_link")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="moved"
      onSubmit={(e) => {
        e.preventDefault();
        if (url.trim()) void look();
      }}
    >
      <label htmlFor={`${id}-url`} className="settings__label">
        {t("about.address_or_statement")}
      </label>
      <input
        id={`${id}-url`}
        className="fld"
        type="text"
        inputMode="url"
        autoComplete="off"
        placeholder="https://"
        value={url}
        disabled={busy}
        onChange={(e) => setUrl(e.target.value)}
      />
      <Button size="sm" type="submit" isPending={busy} isDisabled={!url.trim()}>
        {t("team.go")}
      </Button>
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </form>
  );
}

/** The owner's form on «О кристалле»: «Новый адрес» → «Адрес» → «Подписать» → «Заявление» · «Скопировать». */
export function MovedSign({ crystal, owner }: { crystal: string; owner: string | null | undefined }) {
  const { t } = useTranslation();
  const id = useId();
  const me = useQuery({
    queryKey: IDENTITY,
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
  });
  const { copy, message } = useCopy(t("record.copy_failed"));
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [made, setMade] = useState<{ statement: string; put: boolean } | null>(null);
  if (!owner || !me.data?.id || me.data.id !== owner) return null;
  const locked = me.data.key?.state === "locked";
  const sign = async () => {
    setBusy(true);
    setFailure("");
    try {
      setMade(
        await withWindow("moved", (win) =>
          aboutApi.signMoved(crystal, url.trim(), win, locked ? password : undefined),
        ),
      );
      setPassword("");
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <div>
        <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
          {t("about.new_address")}
        </Button>
      </div>
    );
  return (
    <div className="moved">
      <h2>{t("about.new_address")}</h2>
      {made ? (
        <>
          <label htmlFor={`${id}-st`} className="settings__label">
            {t("about.statement")}
          </label>
          <textarea
            id={`${id}-st`}
            className="fld moved__statement"
            readOnly
            rows={4}
            value={made.statement}
          />
          {!made.put && <p className="muted">{t("about.no_link")}</p>}
          <Button size="sm" variant="ghost" onPress={() => void copy(made.statement, t("record.copied"))}>
            {t("about.copy")}
          </Button>
          <span aria-live="polite" className="muted">
            {message}
          </span>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim() && (!locked || password)) void sign();
          }}
        >
          <label htmlFor={`${id}-url`} className="settings__label">
            {t("about.address")}
          </label>
          <input
            id={`${id}-url`}
            className="fld"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://"
            value={url}
            disabled={busy}
            onChange={(e) => setUrl(e.target.value)}
          />
          {locked && (
            <>
              <label htmlFor={`${id}-pw`} className="settings__label">
                {t("identity.password")}
              </label>
              <input
                id={`${id}-pw`}
                className="fld"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onChange={(e) => setPassword(e.target.value)}
              />
            </>
          )}
          <Button size="sm" type="submit" isPending={busy} isDisabled={!url.trim() || (locked && !password)}>
            {t("about.sign")}
          </Button>
        </form>
      )}
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
