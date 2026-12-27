// The lines of a list: each line as the style printed it, its marks beside it in a quiet tag. The marks are of the
// window only: the copied and saved text is the lines without them.
import { useTranslation } from "react-i18next";
import type { ReferenceList } from "../../api/references";
import { namesText } from "../../ui/format";
import { Icon } from "../../ui/icons";

const MARK: Record<string, string> = {
  no_year: "refs.incomplete_year",
  draft: "refs.draft",
  translit: "refs.translit",
};

export function Lines({
  lines,
  missing = [],
  left = [],
}: {
  lines: ReferenceList["lines"];
  missing?: string[];
  /** Cited files whose work is not in the list, and chosen rows without a card. */
  left?: string[];
}) {
  const { t } = useTranslation();
  const absent = (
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
        <p className="refs__empty">{t("documents.empty")}</p>
      </>
    );
  return (
    <>
      {absent}
      <ol className="refs__lines">
        {lines.map((line) => (
          <li key={line.id} className="refs__line">
            {/* the service escapes the HTML of a line: only <i>, <b> and <a> come from the style */}
            {/* biome-ignore lint/security/noDangerouslySetInnerHtml: escaped by amemo/cite/rich.py */}
            <span className="refs__text" dangerouslySetInnerHTML={{ __html: line.html }} />
            {line.marks.map((m) => (
              <span key={m} className="refs__mark">
                {t(MARK[m] ?? "refs.incomplete")}
              </span>
            ))}
          </li>
        ))}
      </ol>
    </>
  );
}
