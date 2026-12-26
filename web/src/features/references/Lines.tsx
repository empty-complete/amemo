// The lines of a list: each line as the style printed it, its marks beside it in a quiet tag. The marks are of the
// window only: the copied and saved text is the lines without them.
import { useTranslation } from "react-i18next";
import type { ReferenceList } from "../../api/references";

const MARK: Record<string, string> = { no_year: "refs.incomplete_year", draft: "refs.draft" };

export function Lines({ lines }: { lines: ReferenceList["lines"] }) {
  const { t } = useTranslation();
  if (lines.length === 0) return <p className="refs__empty">{t("documents.empty")}</p>;
  return (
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
  );
}
