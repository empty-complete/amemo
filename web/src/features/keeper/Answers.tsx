// «Ответы»: how long, in which language and with how much effort Catalyst answers in the panel.
import { useTranslation } from "react-i18next";
import { keeperOf, useConnections } from "../chat/api";
import { Group } from "../settings/Row";
import { providerOf, useAgent, useModels, useProviders } from "./api";
import { useDeed } from "./deed";
import { Failed, OneOf, Toggle } from "./parts";
import { useSpending } from "./spending";
import { lengthOf, type Team, useTeam } from "./state";

const LENGTHS = ["brief", "balanced", "detailed"] as const;
/** A language is called by its own name in every language of amemo. */
const TONGUES: Record<string, string> = { ru: "Русский", en: "English" };

export function Answers() {
  const { t } = useTranslation();
  const { query: connections, owner } = useConnections();
  const listed = useProviders(owner);
  const { query: team, change } = useTeam();
  const { query: spending, save } = useSpending();
  const { faultOf, run } = useDeed();
  const agent = useAgent("linker");
  const keeper = keeperOf(connections.data);
  const provider = keeper && providerOf(listed.data?.providers, keeper.client);
  const offered = useModels(provider);
  const error = (!team.data && team.error) || (!spending.data && spending.error);
  if (error) return <Failed error={error} again={() => Promise.all([team.refetch(), spending.refetch()])} />;

  const model = offered.data?.models.find((m) => m.id === keeper?.model);
  const levels = model?.efforts ?? [];
  /** "" — the model says of no level that it is its usual one. */
  const said = (level: string) => t(`keeper.effort_level.${level || "usual"}`, { defaultValue: level });
  // the row has its place until it is known that this model has no levels
  const reading = connections.isPending || listed.isPending || offered.isLoading;
  const effort = agent.isPending ? agent.variables.effort : keeper?.effort;
  // while a change is on its way its new value stands: nothing jumps back and forth
  const sent = change.isPending ? change.variables : undefined;
  const length = sent?.action === "style" ? sent.data.patch.detail : lengthOf(team.data);
  const language = sent?.action === "select" ? sent.data.language : team.data?.language;
  const next = save.isPending ? save.variables.followups : (spending.data?.followups ?? true);
  return (
    <Group>
      <OneOf
        label={t("keeper.length")}
        value={length}
        options={LENGTHS.map((id) => [id, t(`keeper.length_${id}`)])}
        fault={faultOf("length")}
        set={(detail) =>
          void run("length", async () => {
            const base = team.data?.style ?? "";
            await change.mutateAsync({ action: "style", data: { base, patch: { detail } } });
          })
        }
      />
      <OneOf
        label={t("keeper.language")}
        value={language}
        options={[["system", t("keeper.language_system")], ...Object.entries(TONGUES)]}
        fault={faultOf("language")}
        set={(to) =>
          void run("language", async () => {
            const style = team.data?.style ?? "";
            await change.mutateAsync({ action: "select", data: { style, language: to as Team["language"] } });
          })
        }
      />
      {(reading || levels.length > 0) && (
        <OneOf
          label={t("keeper.effort")}
          info={t("keeper.effort_info")}
          value={reading ? undefined : (effort ?? model?.default_effort ?? "")}
          options={[...(model?.default_effort ? [] : [""]), ...levels].map((level) => [level, said(level)])}
          disabled={keeper?.source === "env"}
          fault={faultOf("effort")}
          set={(level) =>
            void run("effort", async () => {
              if (!provider || !keeper?.model) return;
              await agent.mutateAsync({ provider, model: keeper.model, effort: level || null });
            })
          }
        />
      )}
      <Toggle
        label={t("keeper.followups")}
        info={t("keeper.followups_info")}
        on={spending.data && next}
        fault={faultOf("followups")}
        set={(followups) => void run("followups", () => save.mutateAsync({ followups }))}
      />
    </Group>
  );
}
