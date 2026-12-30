// Окно настроек поверх рабочей области, как в Obsidian: открывается кнопкой внизу панели папок и Ctrl+,.
import { Dialog } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Window } from "../../ui/Window";
import { SettingsView } from "./SettingsView";
import { settingsWindow, useSettingsAsks, useSettingsWindow } from "./store";

/** A field in work is kept as when one leaves it: neither Esc nor a press beside the window takes the focus from it. */
function leave() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  settingsWindow.close();
}

export default function SettingsWindow() {
  const { t } = useTranslation();
  const section = useSettingsWindow();
  const asks = useSettingsAsks();
  return (
    <Window isOpen={section != null} onOpenChange={(o) => !o && leave()} className="modal setwin">
      <Dialog className="setwin__in" aria-label={t("settings.title")}>
        {/* a place asked for while the window is open starts it anew */}
        {section != null && (
          <SettingsView key={asks} initial={section} takesFocus close={settingsWindow.close} />
        )}
      </Dialog>
    </Window>
  );
}
