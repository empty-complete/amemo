// The change of the owner with its signature (a20, spec «Кристаллы», «Кристалл переехал»): the amemo of a member
// follows a new owner only when the former one signed the change. «Назначить владельцем» shows the id it signs, and
// signs nothing for an id only the server vouches for; a change made without a signature leaves one line on
// «О кристалле», and the form «Подписать» where the former owner has the key.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { LocalError } from "../../../api/errors";
import { aboutApi } from "../../../api/queries/team";
import type { components } from "../../../api/schema";
import { InfoTip } from "../../../ui/InfoTip";
import { CopyId } from "../../people/CopyId";
import { IDENTITY, keyError, shownId, withWindow } from "../../settings/identity/api";
import { Fault, Group, Row } from "../../settings/Row";
import { Confirm } from "../../team/Confirm";
import "./i18n/load";
import "../../people/i18n/load";
import "../../settings/identity/i18n/load";
import "../../people/people.css";
import "./about.css";

type Page = components["schemas"]["AboutPage"];
type Unsigned = NonNullable<Page["handover"]>;

/** The state of the private key of this computer; undefined while it is read. */
function useKeyState() {
  const me = useQuery({
    queryKey: IDENTITY,
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
  });
  return me.isPending ? undefined : (me.data?.key?.state ?? "none");
}

export const signOwner = (crystal: string, uid: string, to: string, password?: string) =>
  withWindow("owner", (win) => aboutApi.signOwner(crystal, uid, to, win, password));

/** A change nobody signed, in one line: who can sign it, and where. here — this amemo can; the page of a server does
 * not say (no `to`), and its person signs in their own amemo. */
export function unsignedLine(
  change: Unsigned,
  mine: boolean,
  t: TFunction,
  here = change.to !== null,
): string {
  if (!change.able) return t("about.handover_nobody");
  if (!mine) return t("about.handover_ask", { name: change.name ?? change.uid.slice(0, 8) });
  return here ? t("about.handover_own") : t("about.handover_not_here");
}

function NewId({ id, fresh }: { id: string; fresh?: boolean }) {
  const { t } = useTranslation();
  const shown = { id: shownId(id) };
  return (
    <p className="people__id">
      <CopyId id={id}>{fresh ? t("people.claim.new_id", shown) : t("people.id", shown)}</CopyId>
    </p>
  );
}

/** «Назначить владельцем» on the computer with the key of the owner: the id of the new owner stands before the
 * signature. A locked key asks for its password; without it the change goes unsigned, as in a browser of the server. */
export function MakeOwner({
  name,
  to,
  fresh,
  onClose,
  run,
}: {
  name: string;
  to: string;
  /** the server named this id in place of the one known here: the change goes, and nothing is signed */
  fresh?: boolean;
  onClose: () => void;
  /** sign — with the signature of the key, opened by the password when it is locked */
  run: (sign: boolean, password?: string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const key = useKeyState();
  const [password, setPassword] = useState("");
  const locked = key === "locked" && !fresh;
  const loss = t("about.owner_loss");
  return (
    <Confirm
      title={t("about.owner_question", { name })}
      text={fresh ? [loss, t("about.unsigned_id")] : loss}
      action={t("about.appoint")}
      ready={key !== undefined}
      dirty={!!password}
      onClose={onClose}
      run={async () => {
        try {
          await run(!fresh && (!locked || !!password), locked ? password : undefined);
        } catch (e) {
          const words = keyError(e, t);
          throw words ? new LocalError(words) : e;
        }
      }}
    >
      <NewId id={to} fresh={fresh} />
      {locked && (
        <div className="teamdlg__field">
          <span>
            <label htmlFor={`${id}-pw`}>{t("identity.password")}</label>
            <InfoTip>{t("about.unsigned")}</InfoTip>
          </span>
          <input
            id={`${id}-pw`}
            className="fld"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
      )}
    </Confirm>
  );
}

/** «О кристалле» of an administrator after a change without a signature. */
export function Handover({
  crystal,
  owner,
  change,
  onDone,
}: {
  crystal: string;
  owner: string;
  change: Unsigned;
  onDone: (page: Page) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const key = useKeyState();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  if (key === undefined) return null;
  const to = change.to;
  if (!to || (key !== "open" && key !== "locked"))
    return <Row label={unsignedLine(change, !!change.mine, t, false)} />;
  const locked = key === "locked";
  const sign = async () => {
    setBusy(true);
    setFailure("");
    try {
      onDone(await signOwner(crystal, owner, to, locked ? password : undefined));
    } catch (e) {
      setFailure(keyError(e, t) || t("error.code.changed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="setblock about__handover"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && (!locked || password)) void sign();
      }}
    >
      <Group title={t("about.handover")}>
        <Row label={t("identity.words_number")}>
          <span className="people__id setvalue">
            <CopyId id={to}>{shownId(to)}</CopyId>
          </span>
        </Row>
        {locked && (
          <Row label={<label htmlFor={`${id}-pw`}>{t("identity.password")}</label>}>
            <input
              id={`${id}-pw`}
              className="fld"
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={busy}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Row>
        )}
        {failure && <Fault role="alert">{failure}</Fault>}
        <div className="about__actions">
          <Button size="sm" type="submit" isPending={busy} isDisabled={locked && !password}>
            {t("about.sign")}
          </Button>
        </div>
      </Group>
    </form>
  );
}
