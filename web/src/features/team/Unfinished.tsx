// A team connection whose crystal is not set up here yet: the invitation was accepted, setting the crystal up failed.
// It is shown as a row of «Ждёт вас» with «Завершить», the reason is behind its sign: never a silent half state.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi } from "../../api/queries/team";
import { Icon } from "../../ui/icons";
import { Fault, Item } from "../settings/Row";
import { teamError } from "./words";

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
    <Item
      place={item.name}
      mark={<Icon name="cloud" />}
      name={item.crystal_name || item.url}
      fault={t("team.unfinished")}
      why={[item.crystal_name && item.url, item.error].filter(Boolean).join("\n")}
      action={
        person && (
          <Button size="sm" variant="outline" isPending={busy} onPress={() => void finish()}>
            {t("team.finish")}
          </Button>
        )
      }
    >
      {failure && <Fault role="alert">{failure}</Fault>}
    </Item>
  );
}
