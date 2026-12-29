// «Агенты» of one crystal: the same rights from the other side. «The diary is seen by nobody» is one page here, not a
// window for every agent; and a new crystal is opened to a site here.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { ProviderMark, providerOfAgent } from "../../ui/ProviderMark";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Group, Item, None } from "../settings/Row";
import { rightOptions } from "./options";
import { type Mode, type RightsAgent, useCrystalRights, useNoticeSeen } from "./rights";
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
  const place = ({ kind, since }: RightsAgent) =>
    kind === "catalyst"
      ? undefined
      : t(`rights.kind_${kind}`, { day: since && new Date(since).toLocaleDateString(i18n.language) });
  const queryText = filter.trim().toLocaleLowerCase();
  const shown = page.agents.filter((a) => label(a).toLocaleLowerCase().includes(queryText));
  return (
    <>
      {server !== "service" && <None>{t(`rights.server_${server}`)}</None>}
      {(page.agents.length >= 9 || filter) && (
        <input
          className="fld"
          type="search"
          aria-label={t("rights.find_agent")}
          placeholder={t("rights.find_agent")}
          value={filter}
          onChange={(event) => search(event.target.value)}
        />
      )}
      {!shown.length && <None>{t("rights.no_agents")}</None>}
      <Group short>
        <MovingRows className="setlist" order={queryText ? null : shortOrder(shown, (a) => a.who)}>
          {shown.map((agent) => (
            <Item
              key={agent.who}
              mark={
                agent.kind === "catalyst" ? (
                  <CatalystCrystal state="idle" size={32} decorative />
                ) : (
                  <ProviderMark id={providerOfAgent(`model:${agent.who}`) ?? agent.who} />
                )
              }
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
    </>
  );
}
