// «В запись» over a passage selected on a page of a PDF (literature 7.1, lit-19): the button stands by the selection;
// pressing it hands the quote and the page of the file to the page that shows the PDF. The page is the sheet the
// selection starts on (data-page of the sheet); a selection across two pages counts from its first page.
import { Button } from "@heroui/react";
import { type RefObject, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import "../documents/i18n/load";

export interface Picked {
  text: string;
  page: number;
}

/** The selected text inside `root` and the page of the file it starts on; null — nothing selected there. */
export function picked(root: HTMLElement | null, sel: Selection | null): Picked | null {
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  const start = sel.getRangeAt(0).startContainer;
  const el = start instanceof Element ? start : start.parentElement;
  const sheet = el?.closest<HTMLElement>("[data-page]");
  if (!text || !sheet || !root.contains(sheet)) return null;
  const page = Number(sheet.dataset.page);
  return Number.isInteger(page) && page > 0 ? { text, page } : null;
}

export function Selection({
  root,
  onPick,
}: {
  root: RefObject<HTMLElement | null>;
  onPick: (p: Picked) => void;
}) {
  const { t } = useTranslation();
  const [at, setAt] = useState<(Picked & { top: number; left: number }) | null>(null);

  const look = useCallback(() => {
    const host = root.current;
    const sel = window.getSelection();
    const got = picked(host, sel);
    if (!got || !host || !sel) return setAt(null);
    const range = sel.getRangeAt(0);
    // a range without a box (an old engine) puts the button at the top of the view
    const box =
      typeof range.getBoundingClientRect === "function"
        ? range.getBoundingClientRect()
        : host.getBoundingClientRect();
    const frame = host.getBoundingClientRect();
    setAt({
      ...got,
      top: box.bottom - frame.top + host.scrollTop + 4,
      left: box.left - frame.left + host.scrollLeft,
    });
  }, [root]);

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    const up = () => requestAnimationFrame(look);
    host.addEventListener("mouseup", up);
    host.addEventListener("keyup", up);
    host.addEventListener("touchend", up);
    // a selection cleared anywhere hides the button
    const change = () => {
      if (window.getSelection()?.isCollapsed) setAt(null);
    };
    document.addEventListener("selectionchange", change);
    return () => {
      host.removeEventListener("mouseup", up);
      host.removeEventListener("keyup", up);
      host.removeEventListener("touchend", up);
      document.removeEventListener("selectionchange", change);
    };
  }, [root, look]);

  if (!at) return null;
  return (
    <div className="pdf__pick" style={{ top: `${at.top}px`, left: `${at.left}px` }}>
      <Button
        size="sm"
        variant="primary"
        // the selection stays while the button is pressed
        onMouseDown={(e) => e.preventDefault()}
        onPress={() => {
          onPick({ text: at.text, page: at.page });
          setAt(null);
        }}
      >
        {t("docs.do.to_record")}
      </Button>
    </div>
  );
}
