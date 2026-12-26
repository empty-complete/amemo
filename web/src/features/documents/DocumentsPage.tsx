// The page «Документы» (literature, lit-6, lit-17a): every document in one list, «Добавить», the filters and the
// search, the top lines. The rows come from GET /documents without offset (lit-15): a card by its title, or a file
// without a card by its name, a page at a time by a cursor. The side panel of documents (DocumentsPanel) still lives
// beside it; lit-17b takes it away.
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { RegionState } from "../../ui/RegionState";
import { AddDocument } from "./AddDocument";
import { DocumentRow } from "./DocumentRow";
import { Filters } from "./Filters";
import { JobBar } from "./JobBar";
import { type DocumentFilter, useDocuments } from "./useDocuments";
import "./i18n/load";
import "./documents.css";

// Top lines of the page: each part puts its own file in ./top (plan, rule 3.2) and edits no one else's. A file
// exports Top, which takes what the first page knows and shows nothing when it has nothing to say.
export type TopProps = { noCard: number };
const TOPS = Object.entries(
  import.meta.glob<{ Top: (props: TopProps) => ReactNode }>("./top/*.tsx", { eager: true }),
)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, mod]) => ({ path, Top: mod.Top }));

export function DocumentsPage() {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  const owner = session.data?.owner ? session.data.base : undefined;
  const [filter, setFilter] = useState<DocumentFilter>("all");
  const [search, setSearch] = useState("");
  const docs = useDocuments(owner, filter, search);
  const { rows } = docs;
  const narrowed = filter !== "all" || search !== "";
  return (
    <section className="docs-page" aria-labelledby="docs-title">
      <header className="docs-page__head">
        <h1 id="docs-title">{t("docs.title")}</h1>
        {owner && <AddDocument />}
      </header>
      {owner && <JobBar />}
      {owner && TOPS.map(({ path, Top }) => <Top key={path} noCard={docs.noCard} />)}
      {owner && <Filters filter={filter} onFilter={setFilter} onSearch={setSearch} />}
      {docs.error && <p role="alert">{errorText(docs.error, t("chat.offline"))}</p>}
      {docs.isLoading && <RegionState state="loading" />}
      {docs.data && !rows.length && <p className="muted">{t(narrowed ? "docs.none" : "docs.empty")}</p>}
      {rows.length > 0 && (
        <ul className="docs-list">
          {rows.map((doc) => (
            <DocumentRow key={doc.id} doc={doc} />
          ))}
        </ul>
      )}
      {docs.hasNextPage && (
        <button type="button" className="docs-more" onClick={() => void docs.fetchNextPage()}>
          {t("docs.do.more")}
        </button>
      )}
    </section>
  );
}
