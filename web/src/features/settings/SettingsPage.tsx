// Страница /settings — те же места, что в окне настроек (ссылки на /settings не ломаются); грузится лениво.
import { useTranslation } from "react-i18next";
import { usePageName } from "../../app/tabs/names";
import { SettingsView } from "./SettingsView";

export default function SettingsPage() {
  const { t } = useTranslation();
  usePageName(t("settings.title"), "sliders");
  return (
    <section className="settings" aria-label={t("settings.title")}>
      <SettingsView />
    </section>
  );
}
