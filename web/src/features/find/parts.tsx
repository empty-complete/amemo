// What the search window draws: a row, the line of keys under the list, the soft ends of what goes on.
import { type ReactNode, type RefObject, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { filterLabel } from "../../ui/FilterPill";
import { Icon } from "../../ui/icons";
import { MOD_KEY } from "../../ui/platform";
import { drawTitle } from "../../ui/textMarks";
import type { Answer } from "./answer";
import { Lit, marksOf } from "./lit";
import type { Row } from "./rows";

/** Catalyst is his figure in every row that speaks of him; here he does not move. */
export const Sign = ({ icon }: { icon: Row["icon"] }) =>
  icon === "catalyst" ? <CatalystCrystal state="idle" size={20} still decorative /> : <Icon name={icon} />;

/** letters: what was typed and is half bold in the name. */
export function Line({
  row,
  id,
  chosen,
  letters,
}: {
  row: Row;
  id: string;
  chosen: boolean;
  letters: string;
}) {
  const { t } = useTranslation();
  const { name, line } = row;
  const side = row.there ? t("find.in_tab_mark") : row.side;
  return (
    <div
      id={id}
      role="option"
      // the focus stays in the field (aria-activedescendant)
      tabIndex={-1}
      className="frow"
      aria-selected={chosen}
      aria-disabled={row.off || undefined}
    >
      {/* one and the same words for a reader, whatever the row has room for */}
      <span className="sr-only">
        {[name, line?.text, side, row.on && t("find.on")].filter(Boolean).join(", ")}
      </span>
      <Sign icon={row.icon} />
      <span
        className="frow__name"
        aria-hidden="true"
        data-lines={row.page?.to === "/atom/$ref" || row.page?.to === "/object/$id" ? "2" : undefined}
      >
        <span>
          {row.chip?.of === "author" ? (
            filterLabel(name, row.chip.value)
          ) : (
            <Lit text={drawTitle(name)} marks={letters ? marksOf(name, letters) : []} />
          )}
        </span>
        {line && (
          <span>
            <Lit text={line.text} marks={line.marks} />
          </span>
        )}
      </span>
      {row.into ? (
        <Icon name="chev" />
      ) : row.on ? (
        <Icon name="tick" className="frow__on" />
      ) : row.key && !row.there ? (
        <small className="frow__key" aria-hidden="true">
          {row.key}
        </small>
      ) : (
        side && (
          <>
            <small aria-hidden="true">{side}</small>
            {row.slim && !row.there && (
              <small className="frow__slim" aria-hidden="true">
                {row.slim}
              </small>
            )}
          </>
        )
      )}
    </div>
  );
}

const Key = ({ children, keys }: { children: ReactNode; keys: string }) => (
  <span>
    {children} <b>{keys}</b>
  </span>
);

/** Which keys work now. A thing is opened, a deed is chosen; Esc goes one step back at a time. */
export function Foot({
  answer,
  choosing,
  chosen,
  tab,
  typed,
}: {
  answer: Answer;
  choosing: boolean;
  chosen: Row | undefined;
  tab: boolean;
  /** There are words in the field for Esc to take away. */
  typed: boolean;
}) {
  const { t } = useTranslation();
  const page = !choosing && !!(chosen?.page || chosen?.every);
  return (
    <div className="fwin__foot" aria-hidden="true">
      {chosen && <Key keys="↵">{t(page || chosen.opens ? "find.open" : "find.choose")}</Key>}
      {page && !tab && <Key keys={`${MOD_KEY} ↵`}>{t("find.beside")}</Key>}
      {!chosen && !choosing && answer.fail && <Key keys="↵">{t("find.retry")}</Key>}
      <Key keys="Esc">{t(choosing ? "find.back" : typed ? "find.wipe" : "window.close")}</Key>
    </div>
  );
}

/** data-before and data-after: at which side the content goes on out of sight. */
export function useEnds(ref: RefObject<HTMLElement | null>, across: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const look = () => {
      const at = across ? el.scrollLeft : el.scrollTop;
      const all = across ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
      el.toggleAttribute("data-before", at > 2);
      el.toggleAttribute("data-after", at < all - 2);
    };
    look();
    el.addEventListener("scroll", look, { passive: true });
    window.addEventListener("resize", look);
    return () => {
      el.removeEventListener("scroll", look);
      window.removeEventListener("resize", look);
    };
  });
}
