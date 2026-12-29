// The name of a helper for the heading over its page.
import { useTranslation } from "react-i18next";
import { helperName } from "./helpers";
import { useTeam } from "./state";
import "./i18n/load";

export function HelperName({ id }: { id: string }) {
  const { t } = useTranslation();
  const { query } = useTeam();
  const helper = query.data?.roles.find((r) => r.id === id);
  if (helper) return helperName(t, helper);
  return t(`search.writerRole.${id}`, { defaultValue: t("keeper.team.one") });
}
