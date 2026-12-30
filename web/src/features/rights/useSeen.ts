import { useTranslation } from "react-i18next";
import { useRightsAgents } from "./rights";
import "./i18n/load";

/** What an app lacks, in the words of its row: «3 из 4 кристаллов», «только читает». Empty for one that sees every
 * crystal and writes: only a difference is said. null — not known yet, or there is no such agent. */
export function useSeen(): (who: string) => string[] | null {
  const { t } = useTranslation();
  const all = useRightsAgents();
  return (who) => {
    const agent = all?.agents.find((a) => a.who === who);
    if (!all || !agent) return null;
    if (!all.total) return [];
    const { seen, writes } = agent;
    if (!seen) return [t("rights.nothing")];
    return [
      ...(seen < all.total ? [t("rights.app_some", { seen, count: all.total })] : []),
      // cloud crystals are only read by the rule: that is no difference where there are no others
      ...(!writes && all.own ? [t("rights.reads_only")] : []),
    ];
  };
}
