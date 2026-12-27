// Страница /settings — те же места, что в окне настроек (ссылки на /settings не ломаются); грузится лениво.
import { useTranslation } from "react-i18next";
import { Up } from "./SettingsUp";
import { SettingsView } from "./SettingsView";
import { MENU } from "./store";
import { useTurn } from "./turn";
import "../records/records.css";

export default function SettingsPage() {
  const { t } = useTranslation();
  const turn = useTurn(MENU);
  return (
    <section className="settings" aria-labelledby="settings-title">
      <div className="page-head settings__head">
        <Up turn={turn} />
        <h1 id="settings-title">{t("settings.title")}</h1>
      </div>
      <SettingsView turn={turn} />
    </section>
  );
}
