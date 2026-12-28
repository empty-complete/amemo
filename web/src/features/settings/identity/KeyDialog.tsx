// One window of the private key (save, 12 words, enter, new): the same frame, a title, a line and the buttons.
import { Button } from "@heroui/react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Window, WindowFoot } from "../../../ui/Window";
import "../../write/write.css";
import "./identity.css";

export function KeyDialog({
  title,
  guard,
  busy,
  onClose,
  children,
  actions,
}: {
  title: string;
  guard?: string;
  /** while a request runs the window does not close by Esc or a press outside */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode | ((cancel: () => void) => ReactNode);
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const close = () => (guard ? setAsking(!asking) : onClose());
  return (
    <Window title={title} busy={busy} onOpenChange={(open) => !open && close()}>
      <div className="keydlg__body" inert={asking}>
        {children}
      </div>
      <WindowFoot>
        {asking && guard ? (
          <>
            <span>{guard}</span>
            <Button size="sm" variant="outline" ref={back} onPress={() => setAsking(false)}>
              {t("menu.back")}
            </Button>
            <Button size="sm" onPress={onClose}>
              {t("window.close")}
            </Button>
          </>
        ) : typeof actions === "function" ? (
          actions(close)
        ) : (
          actions
        )}
      </WindowFoot>
    </Window>
  );
}

const back = (button: HTMLButtonElement | null) => button?.focus();
