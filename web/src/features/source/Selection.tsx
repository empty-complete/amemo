// «В запись» over a passage selected on a page of a PDF (literature 7.1, lit-19): the button stands by the selection;
// pressing it hands the quote and the page of the file to the page that shows the PDF. The page is the sheet the
// selection starts on (data-page of the sheet); a selection across two pages counts from its first page.
import { Button } from "@heroui/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Pos } from "./quote";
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

type Marks = { target: number; quotes: string[]; anchor?: Pos };
export type PickText = (text: string, page: number, spans: string[], anchor?: Pos) => void;

/** Учитываем только текст реальных узлов слоя, в том числе внутри уже поставленной отметки.
 * Range в обратном выделении тоже начинается с более ранней границы. */
function startOf(layer: HTMLElement, spans: string[], range: Range): Pos | undefined {
  if (!layer.contains(range.startContainer)) return;
  const before = document.createRange();
  before.selectNodeContents(layer);
  before.setEnd(range.startContainer, range.startOffset);
  let offset = before.toString().length;
  for (const [span, line] of spans.entries()) {
    if (offset < line.length) {
      const start = line.slice(offset).search(/\S/);
      if (start >= 0) return { span, offset: offset + start };
    }
    offset = Math.max(0, offset - line.length);
  }
}

/** В выборе источника текст попадает в поле сразу. Пока за ручку тянут, оставляем прежние узлы
 * слоя текста на месте: оборачивание слова в mark оборвало бы выделение браузера. */
export function usePickerSelection(
  root: HTMLElement | null,
  onSelect: PickText | undefined,
  marks: Marks,
) {
  const [held, setHeld] = useState<Marks>();
  const latest = useRef({ onSelect, marks });
  latest.current = { onSelect, marks };
  const enabled = !!onSelect;
  useEffect(() => {
    if (!root || !enabled) return;
    let touch = false;
    let last: (Picked & { anchor?: Pos }) | null = null;
    const read = () => {
      const sel = window.getSelection();
      const inside = sel?.rangeCount && root.contains(sel.getRangeAt(0).commonAncestorContainer);
      const got = inside ? picked(root, sel) : null;
      if (!got) {
        // Пока ручка проходит по пробелу, у браузера всё ещё есть диапазон.
        if (touch && inside && !sel?.isCollapsed) return;
        last = null;
        setHeld(undefined);
        return;
      }
      const layer = root.querySelector<HTMLElement>(`[data-page="${got.page}"] .textLayer`);
      if (!layer || !sel) return;
      const spans = [...layer.querySelectorAll("span:not(.markedContent)")].map((s) => s.textContent ?? "");
      const anchor = startOf(layer, spans, sel.getRangeAt(0));
      if (
        last?.page === got.page &&
        last.text === got.text &&
        last.anchor?.span === anchor?.span &&
        last.anchor?.offset === anchor?.offset
      ) {
        return;
      }
      last = { ...got, anchor };
      const { marks, onSelect } = latest.current;
      if (touch) setHeld((before) => before ?? marks);
      onSelect?.(got.text, got.page, spans, anchor);
    };
    const start = () => {
      touch = true;
    };
    const end = () => {
      touch = true;
      read();
    };
    const pointer = (e: PointerEvent) => {
      touch = e.pointerType === "touch";
    };
    const change = () => {
      // Маркеры ОС могут изменить границу без нового touchend на странице.
      if (touch || window.getSelection()?.isCollapsed) read();
    };
    const leave = (e: Event) => {
      if (root.contains(e.target as Node)) return;
      touch = false;
      last = null;
      setHeld(undefined);
    };
    root.addEventListener("pointerdown", pointer);
    root.addEventListener("touchstart", start);
    root.addEventListener("touchend", end);
    root.addEventListener("mouseup", read);
    root.addEventListener("keyup", read);
    document.addEventListener("selectionchange", change);
    document.addEventListener("focusin", leave);
    document.addEventListener("pointerdown", leave, true);
    return () => {
      root.removeEventListener("pointerdown", pointer);
      root.removeEventListener("touchstart", start);
      root.removeEventListener("touchend", end);
      root.removeEventListener("mouseup", read);
      root.removeEventListener("keyup", read);
      document.removeEventListener("selectionchange", change);
      document.removeEventListener("focusin", leave);
      document.removeEventListener("pointerdown", leave, true);
    };
  }, [root, enabled]);
  return held;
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
