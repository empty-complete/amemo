// Replace the contents of the same window. Back and a second Escape keep the draft.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { WindowFoot } from "../../ui/Window";
import "./i18n/load";
import "./rows.css";

export function DiscardText({ back, close, text }: { back: () => void; close: () => void; text?: string }) {
  const { t } = useTranslation();
  return (
    <>
      <p role="alert">{text ?? t("storage.lose_text")}</p>
      <WindowFoot>
        <Button size="sm" variant="outline" autoFocus onPress={back}>
          {t("storage.back")}
        </Button>
        <Button size="sm" variant="danger" onPress={close}>
          {t("storage.close")}
        </Button>
      </WindowFoot>
    </>
  );
}
