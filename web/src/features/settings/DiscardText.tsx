// Esc and the cross take the person back to the draft. Only the red button discards it.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { Window, WindowFoot } from "../../ui/Window";
import "./i18n/load";

export function DiscardText({ back, close }: { back: () => void; close: () => void }) {
  const { t } = useTranslation();
  return (
    <Window title={t("storage.lose_text")} onOpenChange={(open) => !open && back()}>
      <WindowFoot>
        <Button size="sm" variant="ghost" onPress={back}>
          {t("storage.back")}
        </Button>
        <Button size="sm" variant="danger" onPress={close}>
          {t("storage.close")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
