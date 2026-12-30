// The value can scroll while the sign that copies it stays in sight.
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { copy } from "./clipboard";

/** what — what it is, for the name of the button; block — a text of several lines, shown whole. */
export function Copy({
  value,
  what,
  block,
  autoFocus,
  onCopied,
}: {
  value: string;
  what: string;
  block?: boolean;
  /** it is what the window is for */
  autoFocus?: boolean;
  onCopied?: () => void;
}) {
  const { t } = useTranslation();
  // An address and the lines of a file go sideways. A command wraps.
  const scroll = !block || value.includes("\n");
  return (
    <div className={block ? "fld apps__copy apps__copy--block" : "fld apps__copy"}>
      {scroll ? (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: what goes sideways must be reached by the keys too
        // biome-ignore lint/a11y/useSemanticElements: keep code and name its Tab stop
        <code data-lines={block ? "" : undefined} tabIndex={0} aria-label={what} role="region">
          {value}
        </code>
      ) : (
        <code>{value}</code>
      )}
      <IconButton
        icon="copy"
        label={t("apps.copy_of", { what })}
        autoFocus={autoFocus}
        onPress={() => void copy(value).then((done) => done && onCopied?.())}
      />
    </div>
  );
}
