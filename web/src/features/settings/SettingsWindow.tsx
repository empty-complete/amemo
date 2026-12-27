// Окно настроек поверх рабочей области, как в Obsidian: открывается кнопкой внизу панели папок и Ctrl+,.
import { Dialog, Heading } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Window } from "../../ui/Window";
import { SettingsView } from "./SettingsView";
import { settingsWindow, useSettingsWindow } from "./store";

export default function SettingsWindow() {
  const { t } = useTranslation();
  const section = useSettingsWindow();
  return (
    <Window
      isOpen={section != null}
      onOpenChange={(o) => !o && settingsWindow.close()}
      isDismissable
      className="modal setwin"
      overlay="modal-overlay settings-backdrop"
    >
      <Dialog className="setwin__in" aria-label={t("settings.title")}>
        <div className="setwin__bar">
          <Heading slot="title" className="setwin__title">
            {t("settings.title")}
          </Heading>
          <IconButton icon="cross" label={t("window.close")} onPress={() => settingsWindow.close()} />
        </div>
        {section != null && <SettingsView key={section} initial={section} />}
      </Dialog>
    </Window>
  );
}
