// «Уже есть» → «Ссылка»: the link of «Добавить компьютер» on the computer that has the key. The field reads it at once
// and says whose it is; «Подключить» is the yes. Every crystal of it gets a row, and «Повторить» tries once more.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshTeam, remoteApi } from "../../../api/queries/team";
import { InfoTip } from "../../../ui/InfoTip";
import { afterPair, readPair } from "../../team/pairLink";
import { keyError } from "./api";

type Paired = Awaited<ReturnType<typeof remoteApi.pair>>;
type State = Paired["crystals"][number]["state"];
const LINE: Record<State, string> = {
  connected: "identity.join_done",
  unreachable: "identity.join_no_link",
  waits: "identity.join_waits",
  other_id: "identity.join_other_id",
  refused: "identity.join_closed",
};

/** The body and the buttons of the mode; `taken` — the service has worked on the link: the Profile is read again. */
export function useLink(): {
  body: ReactNode;
  actions: (close: () => void) => ReactNode;
  busy: boolean;
  taken: boolean;
} {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const field = useId();
  const [text, setText] = useState("");
  const [paired, setPaired] = useState<Paired | null>(null);
  const [taken, setTaken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const found = readPair(text);
  const { again, stuck } = afterPair(paired?.crystals);

  const connect = async () => {
    if (!found || busy) return;
    setBusy(true);
    setFailure("");
    try {
      setPaired(await remoteApi.pair(found.link));
      setTaken(true);
      refreshTeam(qc);
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const body = (
    <>
      <div className="keydlg__line">
        <label htmlFor={field}>{t("identity.link_field")}</label>
        <InfoTip label={t("identity.link_tip")} align="end">
          {t("identity.link_where")}
        </InfoTip>
      </div>
      <input
        id={field}
        className="fld"
        autoComplete="off"
        spellCheck={false}
        // biome-ignore lint/a11y/noAutofocus: the field opens on the person's press
        autoFocus
        readOnly={busy}
        value={text}
        onChange={(e) => {
          const value = e.target.value;
          setText(value);
          setPaired(null);
          setFailure(value.trim() && !readPair(value) ? t("identity.not_link") : "");
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          void connect();
        }}
      />
      {found && !paired && (
        <p role="status">{t("identity.link_found", { name: found.name, count: found.crystals })}</p>
      )}
      {paired && (
        <ul className="keydlg__join">
          {paired.crystals.map((c) => (
            <li key={c.crystal}>
              <span role="status">{t(LINE[c.state], { crystal: c.name ?? c.crystal.slice(0, 8) })}</span>
            </li>
          ))}
        </ul>
      )}
      {stuck && <p className="muted">{t("identity.link_new")}</p>}
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </>
  );
  const actions = (close: () => void) => (
    <>
      <Button size="sm" variant={paired && !again ? "primary" : "ghost"} isDisabled={busy} onPress={close}>
        {t(paired ? "identity.done" : "identity.cancel")}
      </Button>
      {(!paired || again) && (
        <Button size="sm" isPending={busy} isDisabled={!found} onPress={() => void connect()}>
          {t(paired ? "identity.retry" : "identity.connect")}
        </Button>
      )}
    </>
  );
  return { body, actions, busy, taken };
}
