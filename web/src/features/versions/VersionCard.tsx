// The history on a phone (FINAL 14): a line over the title that says which version stands under it, and stays while the
// text goes. Its rows lie over the page; a choice or a press beside them closes them, the arrow keys do not.
import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { VersionNode } from "../../api/queries/versions";
import { Unfold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Who } from "./Who";
import { personName, shortDate } from "./words";
import "./i18n/load";
import "./versions.css";

/** The row that is the one stop of Tab in the list: the chosen one. */
export const chosenRow = (box: HTMLElement | null) =>
  box?.querySelector<HTMLElement>('[data-row][tabindex="0"]');

export function VersionCard({
  node,
  withTime,
  present,
  open,
  head,
  onOpen,
  onBack,
  children,
}: {
  /** The chosen version. */
  node: VersionNode | undefined;
  withTime: boolean;
  /** It is the text of today. */
  present: boolean;
  open: boolean;
  /** The button of its line. */
  head: RefObject<HTMLButtonElement | null>;
  onOpen: (open: boolean) => void;
  onBack: () => void;
  /** The rows. */
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open && rows.current?.contains(document.activeElement)) head.current?.focus({ preventScroll: true });
  }, [open, head]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      // the menu of a row stands elsewhere, and belongs to it
      if (!at?.closest(".vcard, .palette")) onOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open, onOpen]);
  const said = () => {
    if (!node) return null;
    if (node.proposal) return t("page.proposes", { name: personName(t, node.who) });
    if (present) return t("versions.now");
    return (
      <>
        <span className="vcard__who">
          <Who node={node} />
        </span>
        <time dateTime={node.at}>, {shortDate(node.at, i18n.language, withTime)}</time>
      </>
    );
  };
  return (
    <section className="vcard" aria-label={t("page.panel.versions")}>
      <div className="vcard__head">
        <IconButton icon="back" label={t("nav.back")} onPress={() => onBack()} />
        <button
          ref={head}
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onOpen(!open)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            onOpen(true);
            requestAnimationFrame(() => chosenRow(rows.current)?.focus({ preventScroll: true }));
          }}
        >
          <b>{t("page.panel.versions")}</b>
          <span data-warn={!!node?.proposal || undefined}>{said()}</span>
          <Icon name="down" size={14} className="turns" />
        </button>
      </div>
      <div ref={rows} className="vcard__rows">
        <Unfold open={open} id={id}>
          <div className="vcard__in">{children}</div>
        </Unfold>
      </div>
    </section>
  );
}
