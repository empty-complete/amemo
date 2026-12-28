// The style menu of the list window: the styles of the table in its order; a GOST edition carries its purpose.
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { ReferenceStyle } from "../../api/references";
import { Select } from "../../ui/Select";
import { settingsWindow } from "../settings/store";
import { styleGroups } from "./styleGroups";
import "../styles/i18n/load";

/** The last row «Стили…»: it opens «Библиография» of the settings, it is not a style. */
const MANAGE = "__styles__";

export function styleName(t: TFunction, s: ReferenceStyle, lang: string): string {
  if (s.origin === "shipped") return t(`refs.styles.${s.id}`, { defaultValue: s.name });
  return lang === "en" ? s.name_en : s.name;
}

export function StyleSelect({
  styles,
  value,
  onChange,
}: {
  styles: ReferenceStyle[];
  value: string;
  onChange: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Select
      label={t("refs.style")}
      value={value}
      onChange={(id) => (id === MANAGE ? settingsWindow.open("documents/library/style") : onChange(id))}
    >
      {styleGroups(styles).map(({ key, items }) => (
        <optgroup key={key} label={t(`styles.${key}`)}>
          {items.map((s) => (
            <option key={s.id} value={s.id}>
              {styleName(t, s, i18n.language)}
            </option>
          ))}
        </optgroup>
      ))}
      <option value={MANAGE}>{t("refs.do.styles")}</option>
    </Select>
  );
}
