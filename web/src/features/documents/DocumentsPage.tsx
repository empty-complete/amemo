// The page «Документы» (literature, lit-6, lit-8, lit-17a, lit-17b): every document in one list, «Добавить», files
// dropped on the page, the filters and the search, the top lines, rows chosen for the selection bar. The rows come
// from GET /documents without offset (lit-15): a card by its title, or a file without a card by its name, a page at
// a time by a cursor.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { type ComponentType, type DragEvent, lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { usePageMemory } from "../../app/tabs/memory";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { AddDocument } from "./AddDocument";
import { addAll } from "./addBytes";
import { DocumentRow } from "./DocumentRow";
import { Filters } from "./Filters";
import { isListFile } from "./importTypes";
import { JobBar } from "./JobBar";
import { SelectionBar } from "./SelectionBar";
import {
  allRows,
  CHOICE,
  type DocumentFilter,
  type DocumentRowData,
  FILTERS,
  useDocuments,
} from "./useDocuments";
import "./i18n/load";
import "./documents.css";

const Import = lazy(() => import("./Import"));

/** What a top line may use from the first page of the list. */
export type TopProps = { noCard: number };
// the lines at the top of the page, one file per part (plan, rule 3.2), each exporting Top, which shows nothing when
// it has nothing to say: top/Held.tsx (lit-8), top/NoCard.tsx (lit-17a)
const TOP = Object.entries(import.meta.glob<{ Top: ComponentType<TopProps> }>("./top/*.tsx", { eager: true }))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, m]) => ({ path, Top: m.Top }));

// the actions under «Ещё», one file per part (plan, rule 3.2): more/check.tsx is the first (lit-9); actions/ is the
// folder of the selection bar
const ACTIONS = Object.entries(import.meta.glob<{ default: ComponentType }>("./more/*.tsx", { eager: true }))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, m]) => m.default);

function More() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <span className="docs-menu">
      <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => setOpen(!open)}>
        <Icon name="more" />
        {t("docs.do.more")}
      </Button>
      <Unfold open={open}>
        <span className="docs-menu__list">
          {ACTIONS.map((Action, i) => (
            <Action key={String(i)} />
          ))}
        </span>
      </Unfold>
    </span>
  );
}

/** One element for all drawings: a new one would go there again each time, and each step draws the page anew. */
const AWAY = <Navigate to="/records" replace />;

export function DocumentsPage() {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  const owner = session.data?.owner ? session.data.base : undefined;
  // the filter and the typed words come back with the page
  const [picked, setPicked] = usePageMemory<DocumentFilter>("docs.filter", "all");
  const filter = FILTERS.includes(picked) ? picked : "all";
  const [words, setWords] = usePageMemory("docs.words", "");
  const [search, setSearch] = useState(() => words.trim());
  const docs = useDocuments(owner, filter, search);
  const { rows } = docs;
  const narrowed = filter !== "all" || search !== "";
  // the choice of the selection bar, by row id; rows a new filter hides stay chosen until «Снять» or an action
  const [chosen, setChosen] = useState<Map<string, DocumentRowData>>(() => new Map());
  // «Все»: the filter and the search it was pressed for, with the rows it brought
  const [whole, setWhole] = useState<(Awaited<ReturnType<typeof allRows>> & { view: string }) | null>(null);
  const view = `${filter} ${search}`;
  const choose = (doc: DocumentRowData, on: boolean) => {
    if (!on) setWhole(null);
    setChosen((was) => {
      const next = new Map(was);
      if (on) next.set(doc.id, doc);
      else next.delete(doc.id);
      return next;
    });
  };
  const clear = () => {
    setWhole(null);
    setChosen(new Map());
  };
  const every = useMutation({
    mutationFn: (asked: { filter: DocumentFilter; search: string }) => allRows(asked.filter, asked.search),
    onSuccess: (got, asked) => {
      // rows chosen before under another filter stay; the choice as a whole keeps to its limit
      setChosen((was) => {
        const next = new Map(was);
        for (const doc of got.rows) if (next.size < CHOICE) next.set(doc.id, doc);
        return next;
      });
      setWhole({ ...got, view: `${asked.filter} ${asked.search}` });
    },
  });
  const pressed = whole?.view === view ? whole : null;
  const loaded = !docs.hasNextPage && rows.length > 0 && rows.every((doc) => chosen.has(doc.id));
  const client = useQueryClient();
  const [over, setOver] = useState(false);
  // a .bib, .ris or .json dropped on the page opens «Импорт» (lit-27); other files are added as documents
  const [list, setList] = useState<File | null>(null);
  const dropped = useMutation({
    mutationFn: (files: File[]) => addAll(files, "drop"),
    onSettled: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  // files dragged from the system (HTML5 drag: the desktop window gives bytes, not a path): amemo finds them on the
  // disk or holds them until a place is known; records dragged inside the page are not files and pass
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (!owner) return;
    const lists = files.filter((f) => isListFile(f.name));
    const rest = files.filter((f) => !isListFile(f.name));
    if (lists[0]) setList(lists[0]);
    if (rest.length) dropped.mutate(rest);
  };
  // the documents belong to the own service: on a cloud server the page has nothing and the menu does not name it
  if (session.data && !owner) return AWAY;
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
      {owner && TOP.map(({ path, Top }) => <Top key={path} noCard={docs.noCard} />)}
      {owner && <JobBar />}
      {list && (
        <Suspense fallback={null}>
          <Import initial={list} onClose={() => setList(null)} />
        </Suspense>
      )}
      {owner && (
        <p className="docs-drop muted" aria-hidden={!over}>
          {t("docs.drop")}
        </p>
      )}
      {dropped.data?.added ? (
        <p role="status">
          {t("docs.added", { count: dropped.data.added })}
          {dropped.data.cut && ` · ${t("error.partly")}`}
        </p>
      ) : null}
      {dropped.data?.refused.map((r) => (
        <p key={r.name} role="alert" className="docs-add__refused">
          {r.name}: {errorText(r.error, t("chat.offline"))}
        </p>
      ))}
      {dropped.error && <p role="alert">{errorText(dropped.error, t("chat.offline"))}</p>}
      {owner && (
        <Filters filter={filter} onFilter={setPicked} words={words} onWords={setWords} onSearch={setSearch} />
      )}
      <SelectionBar
        rows={[...chosen.values()]}
        clear={clear}
        every={{
          on: !!pressed || loaded,
          cut: !!pressed && (pressed.cut || pressed.rows.some((doc) => !chosen.has(doc.id))),
          busy: every.isPending,
          error: every.error,
          pick: (on) => (on ? every.mutate({ filter, search }) : clear()),
        }}
        done={() => {
          clear();
          void client.invalidateQueries({ queryKey: ["documents"] });
        }}
      />
      {docs.error && <p role="alert">{errorText(docs.error, t("chat.offline"))}</p>}
      {docs.isLoading && <RegionState state="loading" />}
      {docs.data && !rows.length && <p className="muted">{t(narrowed ? "docs.none" : "docs.empty")}</p>}
      {rows.length > 0 && (
        <ul className="docs-list">
          {rows.map((doc) => (
            <DocumentRow
              key={doc.id}
              doc={doc}
              chosen={chosen.has(doc.id)}
              onChoose={(on) => choose(doc, on)}
            />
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
