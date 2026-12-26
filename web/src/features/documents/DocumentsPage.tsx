// The page «Документы» (literature, lit-6): the documents amemo knows, where each file lies, and «Добавить». The rows
// come from GET /documents without offset (lit-15): a card by its title, or a file without a card by its name, a page
// at a time by a cursor. The side panel of documents (DocumentsPanel) still lives beside it; lit-17b takes it away.
import { Button } from "@heroui/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ComponentType, type DragEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatSize } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { FileState } from "../source/FileState";
import { AddDocument } from "./AddDocument";
import { addBytes } from "./addBytes";
import { JobBar } from "./JobBar";
import "./i18n/load";
import "./documents.css";

// the lines at the top of the page, one file per part (plan, rule 3.2): top/Held.tsx is the first (lit-8)
const TOP = Object.entries(import.meta.glob<{ default: ComponentType }>("./top/*.tsx", { eager: true }))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, m]) => m.default);

/** «Удалить» of a row «Без места»: the question, then the held bytes are erased; a cited file stays: «Записи: 14». */
function RemoveHeld({ row }: { row: { digest?: string | null } }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: async () =>
      data(await api.DELETE("/documents/held/{digest}", { params: { path: { digest: row.digest ?? "" } } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  const err = remove.error;
  const cited = err instanceof ApiError && err.code === "records" ? Number(err.extra.count ?? 0) : null;
  return (
    <span className="docs-row__remove">
      <IconButton icon="trash" label={t("docs.held.do.remove")} onPress={() => setAsking(!asking)} />
      {asking && !remove.isSuccess && (
        <span>
          <span>{t("docs.held.remove", { count: 1 })}</span>{" "}
          <Button size="sm" variant="danger" onPress={() => remove.mutate()} isDisabled={remove.isPending}>
            {t("docs.held.do.remove")}
          </Button>
        </span>
      )}
      {cited !== null && <span role="alert">{t("docs.records", { count: cited })}</span>}
      {err && cited === null && <span role="alert">{errorText(err, t("chat.offline"))}</span>}
    </span>
  );
}

type DocumentRows = components["schemas"]["DocumentRows"];

// the actions under «Ещё», one file per part (plan, rule 3.2): actions/check.tsx is the first (lit-9)
const ACTIONS = Object.entries(
  import.meta.glob<{ default: ComponentType }>("./actions/*.tsx", { eager: true }),
)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, m]) => m.default);

function More() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <span className="docs-more">
      <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => setOpen(!open)}>
        <Icon name="more" />
        {t("docs.do.more")}
      </Button>
      {open && (
        <span className="docs-more__list">
          {ACTIONS.map((Action, i) => (
            <Action key={String(i)} />
          ))}
        </span>
      )}
    </span>
  );
}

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
  const client = useQueryClient();
  const [over, setOver] = useState(false);
  const dropped = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) await addBytes(file, "drop");
      return files.length;
    },
    onSettled: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  // files dragged from the system (HTML5 drag: the desktop window gives bytes, not a path): amemo finds them on the
  // disk or holds them until a place is known; records dragged inside the page are not files and pass
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length && owner) dropped.mutate(files);
  };
  return (
    <section
      className="docs-page"
      aria-labelledby="docs-title"
      data-over={over || undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <header className="docs-page__head">
        <h1 id="docs-title">{t("docs.title")}</h1>
        {owner && <AddDocument />}
        {owner && ACTIONS.length > 0 && <More />}
      </header>
      {owner && TOP.map((Top, i) => <Top key={String(i)} />)}
      {owner && <JobBar />}
      {owner && (
        <p className="docs-drop muted" aria-hidden={!over}>
          {t("docs.drop")}
        </p>
      )}
      {dropped.data ? <p role="status">{t("docs.added", { count: dropped.data })}</p> : null}
      {dropped.error && <p role="alert">{errorText(dropped.error, t("chat.offline"))}</p>}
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
              {doc.state === "no_place" && doc.digest && <RemoveHeld row={doc} />}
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
