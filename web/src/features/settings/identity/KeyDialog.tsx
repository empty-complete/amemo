// One window of the private key (save, 12 words, enter, new): the same frame, a title, a line and the buttons.
import type { ReactNode } from "react";
import { Window, WindowFoot } from "../../../ui/Window";
import "../../write/write.css";
import "./identity.css";

export function KeyDialog({
  title,
  busy,
  onClose,
  children,
  actions,
}: {
  title: string;
  /** while a request runs the window does not close by Esc or a press outside */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <Window title={title} busy={busy} onOpenChange={(open) => !open && onClose()}>
      <div className="keydlg__body">{children}</div>
      <WindowFoot>{actions}</WindowFoot>
    </Window>
  );
}
