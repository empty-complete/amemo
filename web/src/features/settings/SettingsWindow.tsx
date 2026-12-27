// Окно настроек поверх рабочей области, как в Obsidian: открывается кнопкой внизу панели папок и Ctrl+,.
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { SettingsView } from "./SettingsView";
import { settingsWindow, useSettingsAsks, useSettingsWindow } from "./store";
import { useTurn } from "./turn";
import { Up } from "./Up";

export default function SettingsWindow() {
  const { t } = useTranslation();
  const section = useSettingsWindow();
  const asks = useSettingsAsks();
  return (
    <ModalOverlay
      isOpen={section != null}
      onOpenChange={(o) => !o && settingsWindow.close()}
      isDismissable
      className="modal-overlay settings-backdrop"
    >
      <Modal className="modal setwin">
        <Dialog className="setwin__in" aria-label={t("settings.title")}>
          {section != null && <Inside key={asks} section={section} />}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The head and the place asked for: a place asked for while the window is open starts them anew. */
function Inside({ section }: { section: string }) {
  const { t } = useTranslation();
  const turn = useTurn(section);
  return (
    <>
      <div className="setwin__bar">
        <Up turn={turn} />
        <Heading slot="title" className="setwin__title">
          {t("settings.title")}
        </Heading>
        <IconButton icon="cross" label={t("window.close")} onPress={() => settingsWindow.close()} />
      </div>
      <SettingsView initial={section} turn={turn} takesFocus />
    </>
  );
}
