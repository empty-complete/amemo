// What a page of the settings says and does at its top: one quiet line and one button, or «…». Where they stand is the
// business of the frame (SettingsView.tsx, settings.css): on a top page under ×, on a page behind it and on a phone in
// the line of the title, the quiet line under both.
import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

/** The place over the rows of the open page; the frame gives it. */
export const HeadPlace = createContext<HTMLElement | null>(null);

export function PageHead({ lead, children }: { lead?: ReactNode; children?: ReactNode }) {
  const place = useContext(HeadPlace);
  return (
    place &&
    createPortal(
      <>
        {lead && <p className="setpage__lead">{lead}</p>}
        {children && <div className="setpage__acts">{children}</div>}
      </>,
      place,
    )
  );
}
