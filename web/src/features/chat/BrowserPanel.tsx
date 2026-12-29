import { useTranslation } from "react-i18next";
import "../keeper/catalyst-ui.css";

export type Citation = {
  url?: string;
  text?: string;
  quote?: string;
  title?: string;
  author?: string;
  object?: string;
  page?: number;
  version?: number;
};
/** The sources a research read: each one a link (title, else the quote, else the address) with its author; a quote
 *  below when it differs from the title. Addresses and document ids are not shown as text. */
export function BrowserPanel({ items }: { items: Citation[] }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <aside aria-label={t("research.sources")} className="cat-cites">
      <ul>
        {items.map((item, i) => {
          const name = item.title || item.text || item.quote || host(item.url) || t("research.sources");
          const quote = item.quote && item.quote !== name ? item.quote : null;
          return (
            <li key={item.url ?? item.object ?? i}>
              {item.url ? (
                <a href={item.url} target="_blank" rel="noreferrer noopener" className="chat-source">
                  {name}
                </a>
              ) : (
                <span>{name}</span>
              )}
              {(item.author || item.page != null) && (
                <span className="muted">
                  {[item.author, item.page != null ? t("research.page", { page: item.page }) : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {quote && <q className="muted">{quote}</q>}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

function host(url?: string) {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
