// One window of the private key (save, 12 words, enter, new): the same frame, a title, a line and the buttons.
import type { ReactNode } from "react";
import { Window, WindowFoot } from "../../../ui/Window";
import { Guard, useLoss } from "../../connections/Guard";
import "../../write/write.css";
import "./i18n/load";
import "./identity.css";

export function KeyDialog({
  title,
  guard,
  busy,
  onClose,
  children,
  actions,
}: {
  title: ReactNode;
  guard?: string;
  /** while a request runs the window does not close by Esc or a press outside */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode | ((cancel: () => void) => ReactNode);
}) {
  const loss = useLoss(!!guard, onClose);
  return (
    <Window title={title} busy={busy} onOpenChange={(open) => !open && loss.close()}>
      <div className="keydlg__body" inert={loss.asking}>
        {children}
      </div>
      <WindowFoot>
        {loss.asking && guard ? (
          <Guard text={guard} back={loss.back} onClose={onClose} />
        ) : typeof actions === "function" ? (
          actions(loss.close)
        ) : (
          actions
        )}
      </WindowFoot>
    </Window>
  );
}
