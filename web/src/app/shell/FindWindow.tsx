import { useTranslation } from "react-i18next";
import { CommandField } from "../../features/palette/CommandField";
import { Window } from "../../ui/Window";
import { findWindow, useFindWindow } from "./find";

/** The search window: the field of records and commands over the page. */
export default function FindWindow() {
  const { t } = useTranslation();
  const beside = useFindWindow()?.beside;
  return (
    <Window title={t("nav.find")} onOpenChange={(open) => !open && findWindow.close()}>
      {/* biome-ignore lint/a11y/useSemanticElements: role=search — стандартный ориентир; <search> ещё не во всех чтецах */}
      <div role="search">
        <CommandField onDone={findWindow.close} beside={beside} />
      </div>
    </Window>
  );
}
