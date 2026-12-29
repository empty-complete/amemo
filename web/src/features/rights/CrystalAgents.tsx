// «Агенты» of one crystal: the same rights from the other side. «The diary is seen by nobody» is one page here, not a
// window for every agent; and a new crystal is opened to a site here.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { ProviderMark } from "../../ui/ProviderMark";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { AppMark } from "../connections/Mark";
import { Group, Item, None, SearchField } from "../settings/Row";
import { rightOptions } from "./options";
import { type Mode, type RightsAgent, useCrystalRights, useNoticeSeen } from "./rights";
import "../settings/i18n/load";
import "./i18n/load";
import "./rights.css";

export function CrystalAgents({ crystal }: { crystal: string }) {
  const { t, i18n } = useTranslation();
  const { query, page, save, failure } = useCrystalRights(crystal);
  const [filter, search] = useState("");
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
  const { server } = page.crystal;
  const label = ({ kind, name }: RightsAgent) =>
    name ?? t(kind === "catalyst" ? "keeper.title" : "rights.others");
  const day = new Intl.DateTimeFormat(i18n.language.startsWith("en") ? "en-GB" : "ru", {
    day: "numeric",
    month: "long",
  });
  const place = ({ kind, since }: RightsAgent) =>
    kind === "catalyst" || kind === "other"
      ? undefined
      : t(`rights.kind_${kind}`, { day: since && day.format(new Date(since)) });
  const mark = (agent: RightsAgent) => {
    if (agent.kind === "catalyst") return <CatalystCrystal state="idle" size={32} decorative />;
    if (agent.kind === "other") return <ProviderMark id={agent.who} />;
    if (agent.kind === "site") return <AppMark host={label(agent)} />;
    return <AppMark program={agent.kind === "program" ? agent.who : null} name={label(agent)} />;
  };
  const queryText = filter.trim().toLocaleLowerCase();
  const shown = page.agents.filter((a) => label(a).toLocaleLowerCase().includes(queryText));
  return (
    <div className="rights-agents">
      {server !== "service" && <None>{t(`rights.server_${server}`)}</None>}
      {(page.agents.length >= 9 || filter) && (
        <SearchField label={t("rights.find_agent")} value={filter} onChange={search} />
      )}
      {!shown.length && <None>{t("rights.no_agents")}</None>}
      <Group short>
        <MovingRows className="setlist" order={queryText ? null : shortOrder(shown, (a) => a.who)}>
          {shown.map((agent) => (
            <Item
              key={agent.who}
              mark={mark(agent)}
              name={label(agent)}
              fault={failure?.at === agent.who && errorText(failure.error, t("region.offline"))}
              state={place(agent)}
              action={
                <Select
                  label={label(agent)}
                  value={agent.effective}
                  disabled={server === "deny"}
                  onChange={(mode) => save.mutate({ who: agent.who, mode: mode as Mode })}
                >
                  {rightOptions(t, server)}
                </Select>
              }
            />
          ))}
        </MovingRows>
      </Group>
    </div>
  );
}
