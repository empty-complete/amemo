// «Журнал» of the background work: a row for each run, the newest first; its name is what came out of it.
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { RegionState } from "../../ui/RegionState";
import { useConnections } from "../chat/api";
import { reasonBase, useMaintenance } from "../maintenance/api";
import { GrayRows, Group, Item } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { wantsAccount } from "../talk/states";
import { programOf, providerOf, useProviders } from "./api";
import { Failed } from "./parts";
import { usePasses } from "./state";
import { bare, momentText, outcome, passLine, reasonText } from "./words";

/** The things «Каталист разобрал» shows; that records were compared changes nothing in them. */
const SHOWN = ["linked", "merged", "typos", "tidied"];

export function Log() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const { owner } = useConnections();
  const { data: status } = useMaintenance();
  const { data: listed } = useProviders(owner);
  const passes = usePasses(status?.last_run?.finished_at);
  if (!passes.data && passes.error) return <Failed error={passes.error} again={passes.refetch} />;
  if (!passes.data)
    return (
      <Group>
        <GrayRows />
      </Group>
    );
  if (!passes.data.length) return <RegionState state="empty" text={t("keeper.log.empty")} />;
  const worker = providerOf(listed?.providers, status?.executors.linker.client ?? "");
  const why = (reason: string) =>
    worker && wantsAccount(reasonBase(reason))
      ? bare(t("keeper.background.out", { name: programOf(worker) }))
      : reasonText(t, reason);
  // everything he changed stands in «Новое», each thing with its way back
  const look = () => {
    settingsWindow.close();
    void navigate({ to: "/news", search: { done: true } });
  };
  return (
    <Group short>
      <ul className="setlist catalyst__log" aria-label={t("settings.keeper.log")}>
        {passes.data.map((pass) => (
          <Item
            key={pass.started_at}
            name={outcome(t, pass)}
            state={passLine(t, lang, pass)}
            fault={pass.result === "failed" && pass.reason ? why(pass.reason) : undefined}
            after={momentText(t, lang, pass.finished_at)}
            onOpen={pass.groups.some(({ group }) => SHOWN.includes(group)) ? look : undefined}
          />
        ))}
      </ul>
    </Group>
  );
}
