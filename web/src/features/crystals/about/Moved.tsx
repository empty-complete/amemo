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
import { Icon } from "../../../ui/icons";
import { useCopy } from "../../../ui/useCopy";
import { IDENTITY, keyError, withWindow } from "../../settings/identity/api";
import { Group, PageRow, Row } from "../../settings/Row";
import "./i18n/load";
import "../../settings/identity/i18n/load";
import "./about.css";

/** Check either the pasted address or the signed text before offering «Перейти». */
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
        {t("about.new_address")}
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

/** A retry signs the same address again. Keep the last signed text available to copy until then. */
export function MovedSign({ crystal, owner }: { crystal: string; owner: string | null | undefined }) {
  const { t } = useTranslation();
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
  const address = url.trim();
  const locked = me.data.key?.state === "locked";
  const sign = async () => {
    setBusy(true);
    setFailure("");
    try {
      setMade(
        await withWindow("moved", (win) =>
          aboutApi.signMoved(crystal, address, win, locked ? password : undefined),
        ),
      );
      setPassword("");
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  if (!open) return <PageRow label={t("about.new_address")} onOpen={() => setOpen(true)} />;
  return (
    <div className="moved">
      <Group title={t("about.new_address")}>
        <form
          className="setblock"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && !made?.put && address && (!locked || password)) void sign();
          }}
        >
          {!made && (
            <Row label={t("about.address")} fault={failure}>
              <input
                aria-label={t("about.address")}
                className="fld"
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="https://"
                value={url}
                disabled={busy}
                onChange={(e) => setUrl(e.target.value)}
              />
            </Row>
          )}
          {locked && !made?.put && (
            <Row label={t("identity.password")}>
              <input
                aria-label={t("identity.password")}
                className="fld"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Row>
          )}
          {made?.put ? (
            <Row
              label={
                <span className="moved__signed" role="status">
                  <bdi dir="ltr">{address}</bdi>
                  <Icon name="check" />
                  <span className="sr-only">{t("about.done")}</span>
                </span>
              }
            />
          ) : made ? (
            <>
              <Row label={t("about.no_link")} fault={failure}>
                <Button size="sm" type="submit" isPending={busy} isDisabled={locked && !password}>
                  {t("region.retry")}
                </Button>
              </Row>
              <Row label={t("about.statement")} hint={<span aria-live="polite">{message}</span>}>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onPress={() => void copy(made.statement, t("record.copied"))}
                >
                  {t("about.copy")}
                </Button>
              </Row>
            </>
          ) : (
            <div className="about__actions">
              <Button
                size="sm"
                type="submit"
                isPending={busy}
                isDisabled={!address || (locked && !password)}
              >
                {t("about.sign")}
              </Button>
            </div>
          )}
        </form>
      </Group>
    </div>
  );
}
