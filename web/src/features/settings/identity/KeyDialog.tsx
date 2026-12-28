// One window of the private key (save, 12 words, enter, new): the same frame, a title, a line and the buttons.
import { type ReactNode, useState } from "react";
import { Window, WindowFoot } from "../../../ui/Window";
import { DiscardText } from "../DiscardText";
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
  title: string;
  guard?: string;
  /** while a request runs the window does not close by Esc or a press outside */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode | ((cancel: () => void) => ReactNode);
}) {
  const [asking, setAsking] = useState(false);
  const close = () => (guard ? setAsking(!asking) : onClose());
  return (
    <Window title={title} busy={busy} onOpenChange={(open) => !open && close()}>
      {asking && guard && <DiscardText text={guard} back={() => setAsking(false)} close={onClose} />}
      <div className="setdraft" hidden={asking}>
        <div className="keydlg__body">{children}</div>
        <WindowFoot>{typeof actions === "function" ? actions(close) : actions}</WindowFoot>
      </div>
    </Window>
  );
}
