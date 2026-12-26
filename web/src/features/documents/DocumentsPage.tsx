// The page «Документы» (literature, lit-6): the documents amemo knows, where each file lies, and «Добавить». The rows
// come from GET /documents without offset (lit-15): a card by its title, or a file without a card by its name, a page
// at a time by a cursor. The side panel of documents (DocumentsPanel) still lives beside it; lit-17b takes it away.
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { FileState } from "../source/FileState";
import { AddDocument } from "./AddDocument";
import { JobBar } from "./JobBar";
import "./i18n/load";
import "./documents.css";

type DocumentRows = components["schemas"]["DocumentRows"];

export function DocumentsPage() {
  const { t, i18n } = useTranslation();
  const session = useQuery(q.session());
  const owner = session.data?.owner ? session.data.base : undefined;
  const docs = useInfiniteQuery({
    queryKey: ["documents", owner],
    enabled: !!owner,
    initialPageParam: "",
    queryFn: async ({ pageParam }) =>
      data(
        await api.GET("/documents", { params: { query: pageParam ? { cursor: pageParam } : {} } }),
      ) as DocumentRows,
    getNextPageParam: (last) => last.cursor ?? undefined,
  });
  const rows = docs.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="docs-page" aria-labelledby="docs-title">
      <header className="docs-page__head">
        <h1 id="docs-title">{t("docs.title")}</h1>
        {owner && <AddDocument />}
      </header>
      {owner && <JobBar />}
      {docs.error && <p role="alert">{errorText(docs.error, t("chat.offline"))}</p>}
      {docs.isLoading && <RegionState state="loading" />}
      {docs.data && !rows.length && <p className="muted">{t("docs.empty")}</p>}
      {rows.length > 0 && (
        <ul className="docs-list">
          {rows.map((doc) => (
            <li key={doc.id} className="docs-row">
              {doc.object ? (
                <Link to="/object/$id" params={{ id: doc.object }} className="docs-row__name">
                  <Icon name={doc.kind === "web" ? "link" : "file"} size={14} />
                  <span>{doc.label}</span>
                </Link>
              ) : (
                <span className="docs-row__name">
                  <Icon name="file" size={14} />
                  <span>{doc.label}</span>
                </span>
              )}
              <FileState state={doc.state} />
              <span className="muted docs-row__size">{formatSize(doc.size, i18n.language)}</span>
            </li>
          ))}
        </ul>
      )}
      {docs.hasNextPage && (
        <button type="button" className="docs-more" onClick={() => void docs.fetchNextPage()}>
          {t("documents.more")}
        </button>
      )}
    </section>
  );
}
