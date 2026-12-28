// A team connection whose crystal is not set up here yet: the invitation was accepted, setting the crystal up failed.
// It is shown as a row with the reason and «Завершить», never left as a silent half state.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi } from "../../api/queries/team";
import { Icon } from "../../ui/icons";
import { RawDetails } from "./RawDetails";
import { readable, teamError } from "./words";
import "./team.css";

export type Unfinished = { name: string; url: string; crystal_name: string | null; error: string | null };

export function UnfinishedRow({ item, person }: { item: Unfinished; person: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const finish = async () => {
    setBusy(true);
    setFailure("");
    try {
      await remoteApi.finish(item.name);
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };
  return (
    <li className="cryrow__item" data-unfinished={item.name}>
      <div className="cryrow">
        <span className="cryrow__main">
          <Icon name="warn" className="teamunfinished__icon" />
          <span className="cryrow__name" data-tip={item.crystal_name ? item.url : ""}>
            {item.crystal_name || item.url}
          </span>
        </span>
        {person && (
          <span className="cryrow__acts">
            <Button size="sm" variant="ghost" isPending={busy} onPress={() => void finish()}>
              {t("team.finish")}
            </Button>
          </span>
        )}
      </div>
      <div className="teamrow__do" data-state="conflict">
        <p>{[t("team.unfinished"), item.error && readable(item.error) ? item.error : ""].join(" ").trim()}</p>
        <RawDetails text={item.error} />
      </div>
      {failure && (
        <p className="cryrow__error" role="alert">
          {failure}
        </p>
      )}
    </li>
  );
}
