// The author scope «Все / Я / Агенты / Каталист» (spec 2026-12-10, item 14): one control for the map header,
// the search results and the side panel's foot, the same React Aria menu as the crystal switcher (ui/PillMenu). A
// chosen scope other than «Все» is marked like an active filter. In the side panel it is an icon button whose name
// and tooltip say the choice («Чьи записи: Все»); its menu opens upwards.
import { SelectValue } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { PillMenu } from "../../ui/PillMenu";
import { SCOPE_CHOICES, type Scope } from "./scope";

export function ScopeSelect({
  value,
  onChange,
  className,
  label,
  icon = false,
}: {
  value: Scope;
  onChange: (scope: Scope) => void;
  className?: string;
  /** The accessible name where another author choice is on the same screen. */
  label?: string;
  /** The icon button of the side panel's foot (the menu opens upwards). */
  icon?: boolean;
}) {
  const { t } = useTranslation();
  // «Агенты и Каталист» (ai) from an older address stays readable until another scope is chosen
  const choices: readonly Scope[] = value === "ai" ? [...SCOPE_CHOICES, "ai"] : SCOPE_CHOICES;
  const items = choices.map((scope) => ({ id: scope, name: t(`search.scope_${scope}`) }));
  const current = t(`search.scope_${value}`);
  const whose = t("library.whose", { who: current });
  return (
    <PillMenu
      label={icon ? whose : (label ?? t("search.scope"))}
      className={className ? `scopesel ${className}` : "scopesel"}
      buttonClassName={icon ? "crysel__btn--icon" : undefined}
      items={items}
      selectedKey={value}
      onSelect={(v) => onChange(v as Scope)}
      active={value !== "all"}
      tip={icon ? whose : undefined}
      placement={icon ? "top end" : "bottom start"}
    >
      {icon ? (
        <Icon name="funnel" />
      ) : (
        <>
          <SelectValue className="crysel__value" />
          <Icon name="down" className="crysel__chev" />
        </>
      )}
    </PillMenu>
  );
}
