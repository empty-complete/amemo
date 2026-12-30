// The lines of a list: each line as the style printed it, its marks beside it in a quiet tag. The marks are of the
// window only: the copied and saved text is the lines without them. «Нет года» leads to the field of the year.
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ReferenceList } from "../../api/references";
import { namesText } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { RowsMove } from "../../ui/motion/RowsMove";
import { recordPath } from "../record/ref";
import { typeset } from "./styleGroups";

const MARK: Record<string, string> = {
  no_year: "refs.incomplete_year",
  draft: "refs.draft",
  translit: "refs.translit",
};

export function Lines({
  lines,
  compact,
  missing = [],
  left = [],
  onLeave,
}: {
  lines: ReferenceList["lines"];
  compact?: boolean;
  missing?: string[];
  /** Cited files whose work is not in the list, and chosen rows without a card. */
  left?: string[];
  /** The person goes to a card: the window closes. */
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLOListElement>(null);
  const absent = !compact && (
    <>
      {missing.length > 0 && (
        <p className="refs__missing">
          <Icon name="warn" />
          {missing.map((key) => (
            <code key={key}>@{key}</code>
          ))}
        </p>
      )}
      {left.length > 0 && (
        <p className="refs__missing">
          <Icon name="warn" />
          <span>{t("refs.left", { names: namesText(left) })}</span>
        </p>
      )}
    </>
  );
  if (lines.length === 0)
    return (
      <>
        {absent}
        <p className="refs__empty">{t("refs.empty")}</p>
      </>
    );
  return (
    <>
      {absent}
      <ol ref={list} className="refs__lines">
        <RowsMove list={list} order={lines.map((line) => line.id).join(" ")} />
        {lines.map((line) => (
          <li key={line.id} className="refs__line">
            {/* the service escapes the HTML of a line: only <i>, <b> and <a> come from the style */}
            {/* biome-ignore lint/security/noDangerouslySetInnerHtml: escaped by amemo/cite/rich.py */}
            <span className="refs__text" dangerouslySetInnerHTML={{ __html: typeset(line.html) }} />
            {!compact &&
              line.marks.map((m) => (
                <span key={m} className="refs__mark">
                  {t(MARK[m] ?? "refs.incomplete")}
                  {m === "no_year" && (
                    <Link {...recordPath(line.id)} search={{ field: "issued" } as never} onClick={onLeave}>
                      {t("refs.do.add")}
                    </Link>
                  )}
                </span>
              ))}
          </li>
        ))}
      </ol>
    </>
  );
}
