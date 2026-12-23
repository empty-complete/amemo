// The author of a version dot or line: the person's name (or «вы»), with the «AI» bubble when an agent wrote for them.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Author } from "../../ui/Author";
import { personName } from "./words";

type VersionPerson = components["schemas"]["VersionPerson"];

export function Who({ who }: { who: VersionPerson | null | undefined }) {
  const { t, i18n } = useTranslation();
  if (!who) return null;
  return (
    <Author
      name={personName(t, who)}
      agent={who.others ? null : who.agent}
      model={who.observed_model}
      effort={who.effort}
      lang={i18n.language}
    />
  );
}
