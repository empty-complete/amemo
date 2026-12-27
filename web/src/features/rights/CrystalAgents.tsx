// «Агенты» of one crystal: the same rights from the other side. «The diary is seen by nobody» is one page here, not a
// window for every agent; and a new crystal is opened to a site here.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Group, Row } from "../settings/Row";
import { rightOptions } from "./options";
import { CATALYST, type Mode, type RightsAgent, useCrystalRights, useNoticeSeen } from "./rights";
import "./i18n/load";
import "./rights.css";

export function CrystalAgents({ crystal }: { crystal: string }) {
  const { t, i18n } = useTranslation();
  const { query, page, save, failure } = useCrystalRights(crystal);
  useNoticeSeen(true);
  if (!page)
    return query.error ? (
      <RegionState
        state="error"
        message={errorText(query.error, t("region.offline"))}
        retry={() => void query.refetch()}
      />
    ) : (
      <RegionState state="loading" />
    );
  const { sort, server } = page.crystal;
  const label = ({ kind, name }: RightsAgent) =>
    name ?? t(kind === "catalyst" ? "keeper.title" : "rights.others");
  const place = ({ kind, since }: RightsAgent) =>
    kind === "catalyst"
      ? undefined
      : t(`rights.kind_${kind}`, { day: since && new Date(since).toLocaleDateString(i18n.language) });
  return (
    <>
      {server !== "service" && <p className="muted">{t(`rights.server_${server}`)}</p>}
      <Group>
        {page.agents.map((agent) => (
          <Row
            key={agent.who}
            label={label(agent)}
            hint={
              failure?.at === agent.who ? (
                <span className="fielderr" role="alert">
                  {errorText(failure.error, t("region.offline"))}
                </span>
              ) : (
                place(agent)
              )
            }
          >
            <Select
              label={label(agent)}
              value={agent.effective}
              disabled={server === "deny"}
              onChange={(mode) => save.mutate({ who: agent.who, mode: mode as Mode })}
            >
              {rightOptions(t, server, sort === "cloud" && agent.who === CATALYST)}
            </Select>
          </Row>
        ))}
      </Group>
    </>
  );
}

export default function AgentsWindow({
  id,
  name,
  onClose,
}: {
  id: string;
  name: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const title = t("rights.agents_title", { name });
  return (
    <Window
      title={
        <>
          {title} <InfoTip>{t("rights.agents_info")}</InfoTip>
        </>
      }
      label={title}
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="rights-window">
        <CrystalAgents crystal={id} />
      </div>
      <WindowFoot>
        <Button onPress={onClose}>{t("rights.done")}</Button>
      </WindowFoot>
    </Window>
  );
}
