// The versions in a narrow page (FINAL 14): a closed card over the title that says which one stands under it. Its rows
// open in place; a choice closes them, the arrow keys leave them open.
import { type ReactNode, useEffect, useId, useRef } from "react";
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
  count,
  node,
  open,
  focused,
  onOpen,
  onClose,
  children,
}: {
  count: number;
  /** The chosen version. */
  node: VersionNode | undefined;
  open: boolean;
  /** The versions were opened from the page of the record: the head takes the focus. */
  focused: boolean;
  onOpen: (open: boolean) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const head = useRef<HTMLButtonElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the versions open
  useEffect(() => {
    if (focused) head.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!open && rows.current?.contains(document.activeElement)) head.current?.focus({ preventScroll: true });
  }, [open]);
  const said = node && (
    <>
      <span aria-hidden="true">· </span>
      <Who node={node} />, {shortDate(node.at, i18n.language)}
    </>
  );
  return (
    <section className="vcard" aria-label={t("page.versions")}>
      <div className="vcard__head">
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
            requestAnimationFrame(() => chosenRow(rows.current)?.focus());
          }}
        >
          <b>{t("page.versions")}</b>
          <span>{count}</span>
          <span className="vcard__said" data-warn={!!node?.proposal || undefined}>
            {node?.proposal ? t("page.proposes", { name: personName(t, node.who) }) : said}
          </span>
          <Icon name="down" size={14} className="turns" />
        </button>
        <IconButton icon="cross" label={t("page.close")} onPress={onClose} />
      </div>
      <div ref={rows}>
        <Unfold open={open} id={id}>
          {children}
        </Unfold>
      </div>
    </section>
  );
}
