import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { type DragEvent, lazy, type ReactNode, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { usePageMemory } from "../../app/tabs/memory";
import { InfoTip } from "../../ui/InfoTip";
import { Leaving, useStays } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { RegionState } from "../../ui/RegionState";
import { useReferenceWindow } from "../references/open";
import { Fault } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { AddDocument } from "./AddDocument";
import { addAll } from "./addBytes";
import { Care } from "./Care";
import { DocumentRow } from "./DocumentRow";
import { Filters } from "./Filters";
import { isListFile } from "./importTypes";
import { JobBar } from "./JobBar";
import { reportAdded } from "./jobUndo";
import { ReadFault } from "./ReadFault";
import { Retractions } from "./Retractions";
import { SelectionBar, useRestore } from "./SelectionBar";
import { look, useCare } from "./useCare";
import {
  allRows,
  askRowsAgain,
  CHOICE,
  type DocumentFilter,
  type DocumentRowData,
  FILTERS,
  useDocuments,
} from "./useDocuments";
import "./i18n/load";
import "./documents.css";

const Import = lazy(() => import("./Import"));
const Export = lazy(() => import("./Export"));
const AWAY = <Navigate to="/records" replace />;

function Empty({ children }: { children: ReactNode }) {
  const here = useStays();
  return (
    <div className={here ? "docs-empty" : undefined} hidden={!here}>
      {children}
    </div>
  );
}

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
  const [choosing, setChoosing] = useState(false);
  const last = useRef<string | null>(null);
  const choose = (doc: DocumentRowData, on: boolean, range: boolean) => {
    const from = range ? rows.findIndex((r) => r.id === last.current) : -1;
    const to = rows.indexOf(doc);
    const target = from < 0 ? [doc] : rows.slice(Math.min(from, to), Math.max(from, to) + 1);
    last.current = doc.id;
    if (!on) setWhole(null);
    setChosen((was) => {
      const next = new Map(was);
      for (const row of target) {
        if (!on) next.delete(row.id);
        else if (next.size < CHOICE) next.set(row.id, row);
      }
      return next;
    });
  };
  const clear = () => {
    setChoosing(false);
    last.current = null;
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
  const care = useCare(!!owner);
  const refs = useReferenceWindow(care.view.data?.filters.all ?? rows.length);
  const [dialog, setDialog] = useState<"export" | "retract">();
  const restore = useRestore();
  const selecting = choosing || chosen.size > 0;
  const counts: Partial<Record<DocumentFilter, number>> = {
    all: care.view.data?.filters.all,
    removed: care.view.data?.filters.removed,
  };
  for (const { code, count } of care.view.data?.lines ?? [])
    if (FILTERS.some((f) => f === code)) counts[code as DocumentFilter] = count;
  const empty =
    docs.isSuccess &&
    (!owner || care.view.isSuccess) &&
    !narrowed &&
    !rows.length &&
    !counts.removed &&
    !docs.isPlaceholderData;
  const blank = docs.isSuccess && !rows.length && !docs.isPlaceholderData && (narrowed || !!counts.removed);
  const fixed = words || search || docs.hasNextPage || docs.isPlaceholderData;
  const [over, setOver] = useState(false);
  // a .bib, .ris or .json dropped on the page opens «Импорт» (lit-27); other files are added as documents
  const [folder, setFolder] = useState<string>();
  const [list, setList] = useState<File | null>(null);
  const dropped = useMutation({
    mutationFn: (files: File[]) => addAll(files, "drop"),
    onSuccess: (got) => {
      reportAdded(got.added, got.created, t, client);
    },
    onSettled: () => void askRowsAgain(client),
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
        <h1 id="docs-title">
          {t("docs.title")}
          <InfoTip>
            {[t("docs.page.about1"), t("docs.page.about2"), t("docs.page.about3")].join("\n")}
          </InfoTip>
        </h1>
        {owner && !empty && <AddDocument onImport={setList} onFolder={setFolder} />}
        {owner && (
          <More
            deeds={[
              { id: "check", label: t("docs.do.check"), run: () => care.start(look) },
              {
                id: "choose",
                label: t("docs.page.choose"),
                run: () => setChoosing(true),
                disabled: !rows.length || filter === "removed",
              },
              { id: "export", label: t("docs.page.export"), run: () => setDialog("export") },
              { id: "list", label: t("docs.page.list"), run: () => refs.open({ all: true }) },
              { id: "retract", label: t("docs.page.retract"), run: () => setDialog("retract") },
              { id: "settings", label: t("docs.page.settings"), run: () => settingsWindow.open("documents") },
            ]}
          />
        )}
      </header>
      {owner && (
        <JobBar folder={folder}>
          {(working) => {
            if (empty || docs.error || docs.isLoading) return null;
            return <Care care={care} show={setPicked} working={working || dropped.isPending} />;
          }}
        </JobBar>
      )}
      {refs.window}
      <Suspense fallback={null}>
        <Leaving>
          {dialog === "export" ? (
            <Export
              source={{ all: true }}
              count={counts.all ?? rows.length}
              onClose={() => setDialog(undefined)}
            />
          ) : dialog === "retract" ? (
            <Retractions onClose={() => setDialog(undefined)} />
          ) : null}
        </Leaving>
      </Suspense>
      <Suspense fallback={null}>
        <Leaving>{list && <Import initial={list} onClose={() => setList(null)} />}</Leaving>
      </Suspense>
      {over && (
        <div className="docs-drop">
          {t("docs.page.drop")}
          <small>{t("docs.page.empty")}</small>
        </div>
      )}
      {dropped.data?.cut && <p role="status">{t("error.partly")}</p>}
      {dropped.data?.refused.map((r) => (
        <Fault key={r.name} role="alert">
          {r.name}: {errorText(r.error, t("chat.offline"))}
        </Fault>
      ))}
      {dropped.error && <Fault role="alert">{errorText(dropped.error, t("chat.offline"))}</Fault>}
      <Leaving>
        {selecting && (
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
              void askRowsAgain(client);
            }}
          />
        )}
      </Leaving>
      {!selecting && owner && !empty && (
        <Filters
          counts={counts}
          filter={filter}
          onFilter={setPicked}
          words={words}
          onWords={setWords}
          onSearch={setSearch}
        />
      )}
      {docs.error && !docs.isFetchNextPageError && (
        <ReadFault error={docs.error} retry={() => void docs.refetch()} />
      )}
      {docs.isFetchNextPageError && <ReadFault error={docs.error} retry={() => void docs.fetchNextPage()} />}
      {docs.isLoading && (
        <RegionState
          state="loading"
          skeleton={
            <div className="docs-list">
              {[1, 2, 3, 4, 5].map((id) => (
                <div key={id} className="skeleton-row" />
              ))}
            </div>
          }
        />
      )}
      <Leaving>
        {empty && (
          <Empty>
            {t("docs.page.empty")}
            <AddDocument onImport={setList} onFolder={setFolder} />
          </Empty>
        )}
      </Leaving>
      {blank && (
        <div className="docs-empty">
          {words ? t("docs.page.nothing") : t("docs.page.blank")}
          {!words && (
            <Button size="sm" variant="outline" onPress={() => setPicked("all")}>
              {t("docs.page.all")}
            </Button>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <MovingRows className="docs-list" order={fixed ? null : shortOrder(rows, (d) => d.id)}>
          {rows.map((doc) => (
            <DocumentRow
              key={doc.id}
              doc={doc}
              chosen={chosen.has(doc.id)}
              selecting={selecting}
              onChoose={(on, range) => choose(doc, on, range)}
              onRestore={
                filter === "removed" && !docs.isPlaceholderData ? () => restore.mutate(doc) : undefined
              }
            />
          ))}
        </MovingRows>
      )}
      {docs.hasNextPage && !docs.isFetchNextPageError && (
        <Button
          size="sm"
          variant="ghost"
          isPending={docs.isFetchingNextPage}
          onPress={() => void docs.fetchNextPage()}
        >
          {t("docs.page.more")}
        </Button>
      )}
    </section>
  );
}
