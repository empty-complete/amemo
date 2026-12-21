// The author scope as one dropdown «Все / Мои / Агентов / Каталиста» (spec 2026-12-10, item 14): the map header and
// search results use the same control. A chosen scope other than «Все» is highlighted like an active filter.
import { useTranslation } from "react-i18next";
import { PillSelect } from "../../ui/PillSelect";
import { SCOPE_CHOICES, type Scope } from "./scope";

const HEIGHT = { height: 32, flexShrink: 0 };

export function ScopeSelect({
  value,
  onChange,
  className,
  label,
}: {
  value: Scope;
  onChange: (scope: Scope) => void;
  className?: string;
  /** The accessible name where another author choice is on the same screen (the library tree). */
  label?: string;
}) {
  const { t } = useTranslation();
  // «ИИ» from an older address stays readable until another scope is chosen
  const choices: readonly Scope[] = value === "ai" ? [...SCOPE_CHOICES, "ai"] : SCOPE_CHOICES;
  return (
    <PillSelect
      label={label ?? t("search.scope")}
      className={className ? `scopesel ${className}` : "scopesel"}
      // as tall as the buttons beside it (the map header), without another stylesheet
      style={HEIGHT}
      value={value === "all" ? "" : value}
      onChange={(v) => onChange((v || "all") as Scope)}
    >
      {choices.map((scope) => (
        <option key={scope} value={scope === "all" ? "" : scope}>
          {t(`search.scope_${scope}`)}
        </option>
      ))}
    </PillSelect>
  );
}
