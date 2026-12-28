// The author of a version in the grey words of the whole program: «Анна», «Claude Code (Анна)», «вы» when nobody is
// named; of a text written together — «Борис, вместе: Анна».
import { useTranslation } from "react-i18next";
import type { VersionNode } from "../../api/queries/versions";
import { AUTHOR_SLOT, WithAuthor, Writer } from "../../ui/Author";
import "./i18n/load";

function One({ who }: Pick<VersionNode, "who">) {
  const { t } = useTranslation();
  const { agent, name, uid, num, label, others } = who;
  if (others) return <>{t("versions.others")}</>;
  if (!agent && !name) return <>{t("versions.you")}</>;
  const person = name ? { uid: uid ?? undefined, name, num, label } : undefined;
  return <Writer agent={agent ?? "person:"} person={person} />;
}

export function Who({ node: { who, together } }: { node: VersionNode }) {
  const { t } = useTranslation();
  if (!together) return <One who={who} />;
  const names = [...together.with, ...(together.more ? [t("versions.others")] : [])].join(", ");
  return <WithAuthor text={t("versions.with", { who: AUTHOR_SLOT, names })} author={<One who={who} />} />;
}
