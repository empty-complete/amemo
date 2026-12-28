import { Button } from "@heroui/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useDrag } from "react-aria";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { allRecordRefs, q, type RecordFilter } from "../../api/queries";
import type { components } from "../../api/schema";
import { RECORD_MIME } from "../../app/shell/Library";
import { recordMark } from "../../app/tabs/names";
import { ChoiceBar } from "../../ui/ChoiceBar";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { KindChip } from "../../ui/KindChip";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { RelativeTime } from "../../ui/RelativeTime";
import { StatusText } from "../../ui/StatusText";
import { useFamily } from "../../ui/useFamily";
import { Window } from "../../ui/Window";
import { ExportForm } from "../bundles/ExportForm";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { useCrystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { MoveCrystalDialog } from "../crystals/MoveCrystalDialog";
import { recordPath } from "../record/ref";
import { useReferenceWindow } from "../references/open";
import { RowSyncMark } from "../team/marks";
import { linkState, writeGate } from "../team/state";
import { MoveDialog } from "../write/MoveDialog";
import { useMoveRecords } from "../write/move";
import { hasFilter, RecordFilters } from "./RecordFilters";
import "./records.css";
import { RowVersionMark } from "../versions/marks";

const About = lazy(() => import("../crystals/about/About").then((m) => ({ default: m.About })));

type Summary = components["schemas"]["RecordSummary"];
type Vocab = components["schemas"]["VocabEntry"][];

export { recordPath };

/** Подпись вида или класса словами, с заглавной буквы: в словарях ядра подписи строчные («факт»).
 * На языке интерфейса, иначе на другом (pickText); нет в словаре — код как есть. */
export function kindLabel(vocab: Vocab | undefined, code: string, lang: string) {
  const v = vocab?.find((x) => x.code === code);
  const text = pickText(v?.label, lang);
  return text ? text.charAt(0).toLocaleUpperCase(lang) + text.slice(1) : code;
}

/** Как выбрали строку: Shift — диапазон от прошлой, иначе — переключить одну. */
export type Pick = { range: boolean };

export function RecordRow({
  r,
  vocab,
  selected,
  onPick,
  crystal,
}: {
  r: Summary;
  vocab?: Vocab;
  /** Name the record's crystal in the second line (every crystal is shown). */
  crystal?: boolean;
  /** Есть — строку можно выбрать: флажок, Shift-щелчок. */
  selected?: boolean;
  onPick?: (p: Pick) => void;
}) {
  const { t, i18n } = useTranslation();
  const family = useFamily();
  // строку можно перетащить на папку слева (React Aria: мышь, касание, клавиатура и чтецы)
  const { dragProps, isDragging } = useDrag({
    getItems: () => [{ [RECORD_MIME]: r.ref, "text/plain": r.label }],
    // щелчок и клавиши по строке — открыть запись, а не начать перетаскивание с клавиатуры (иначе следующий
    // щелчок отменяет перетаскивание); мышью строку тянут как раньше, с клавиатуры — «Перенести в папку»
    hasDragButton: true,
  });
  return (
    <li {...dragProps} data-dragging={isDragging || undefined} data-selected={selected || undefined}>
      {onPick && (
        <input
          type="checkbox"
          className="row__chk"
          aria-label={t("select.one", { what: r.label })}
          checked={!!selected}
          onChange={() => {}}
          // щелчок по флажку — выбор, а не начало перетаскивания строки (useDrag на li)
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onPick({ range: e.shiftKey });
          }}
        />
      )}
      <Link
        className="row"
        {...recordPath(r.ref)}
        data-mark={recordMark(r.kind_or_class, family(r.kind_or_class))}
        onClick={(e) => {
          // Shift выбирает строку; с Ctrl/⌘ запись открывается рядом, в новой вкладке
          if (!onPick || !e.shiftKey || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          e.stopPropagation();
          onPick({ range: true });
        }}
      >
        <span className="main">
          <span className="line1">
            <KindChip kind={r.kind_or_class} label={kindLabel(vocab, r.kind_or_class, i18n.language)} />
            <span className="ttl">{r.label}</span>
          </span>
          <span className="line2">
            {crystal && r.crystal && <CrystalLabel name={r.crystal.name} />}
            {r.about?.map((a) => (
              <span key={a.ref}>{a.label}</span>
            ))}
            {r.folder && <span>{r.folder}</span>}
          </span>
        </span>
        <span className="row__side">
          <RowSyncMark recordRef={r.ref} />
          <RowVersionMark other={r.other_version} />
          <StatusText status={r.status} />
          <RelativeTime at={r.recorded_at} />
        </span>
      </Link>
    </li>
  );
}

/** «Все записи» или содержимое папки; папка — scope.folder записи. Страницы догружаются при прокрутке к концу. */
export function RecordList({
  folder,
  title,
  filter: given = {},
  onFilter,
}: {
  folder: string | null;
  title: string;
  filter?: RecordFilter;
  /** Есть — над списком строка фильтров; значения хранит адрес страницы. */
  onFilter?: (f: RecordFilter) => void;
}) {
  const { t } = useTranslation();
  // the crystal switcher narrows the list like the other filters
  const { id: crystal, labels, crystals } = useCrystal();
  const session = useQuery(q.session());
  const person = !!session.data?.can_write && !!session.data.agent.startsWith("person:");
  const filter: RecordFilter = crystal ? { ...given, crystal } : given;
  const list = useInfiniteQuery(q.recordPages(folder, filter));
  // the kinds of every crystal in the list, not only the main one: a kind never shows as its bare code
  const vocab = useKindVocab(crystal);
  const end = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = end.current;
    if (!el || !hasNextPage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
      },
      { rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total ?? items.length;
  // a crystal kept in brief has no copy here: its page stands in place of the list, and records that stayed on this
  // computer are listed under it. A folder or a filter shows the list as usual
  const remote = crystals.find((c) => c.id === crystal)?.remote;
  const narrowed = folder !== null || hasFilter(given) || !!given.versions || given.author === "memory";
  const brief = !narrowed && remote && linkState(remote) === "off" ? crystal : null;
  const bare = !!brief && items.length === 0;

  // выбор: набор ссылок или «все отобранные» (все записи под фильтром, не только загруженные)
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);
  const anchor = useRef<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [toCrystal, setToCrystal] = useState(false);
  const [exporting, setExporting] = useState<string[] | null>(null);
  const moveMany = useMoveRecords();
  const references = useReferenceWindow();
  const scope = JSON.stringify([folder, filter]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: другой набор — выбор сбрасывается
  useEffect(() => {
    setSel(new Set());
    setAll(false);
    anchor.current = null;
  }, [scope]);
  const clear = () => {
    setSel(new Set());
    setAll(false);
    anchor.current = null;
  };
  const pick = (i: number, p: Pick) => {
    const ref = items[i]?.ref;
    if (!ref) return;
    const previous = anchor.current;
    const rangeStart = p.range && previous !== null ? items.findIndex((row) => row.ref === previous) : -1;
    anchor.current = ref;
    setAll(false);
    setSel((prev) => {
      const next = new Set(prev);
      if (rangeStart >= 0) {
        const [a, b] = [Math.min(rangeStart, i), Math.max(rangeStart, i)];
        for (const r of items.slice(a, b + 1)) next.add(r.ref);
      } else if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  };
  const chosen = all ? total : sel.size;
  // «Перенести в кристалл» only when no chosen record lives in a cloud crystal (it leaves one only as a personal
  // copy) and a crystal without a server is there to take them; «all under the filter» counts the records not loaded
  const chosenIn = (ids: Set<string>) =>
    items.some((r) => (all || sel.has(r.ref)) && !!r.crystal && ids.has(r.crystal.id));
  const cloud = new Set(crystals.filter((c) => c.remote).map((c) => c.id));
  const inCloud =
    chosenIn(cloud) ||
    (all && (crystal ? cloud.has(crystal) : crystals.some((c) => c.remote && c.atoms > 0)));
  const canCrystal = person && crystals.filter((c) => !c.remote).length > 1 && !inCloud;
  // «В папку» changes the record: not for one who only reads, nor in a crystal that is only read
  const onlyRead = new Set(crystals.filter((c) => writeGate(c.remote).read).map((c) => c.id));
  const canFile = person && !chosenIn(onlyRead);
  const refs = () => (all ? allRecordRefs(folder, filter) : Promise.resolve([...sel]));
  const head = (
    <div className="page-head">
      <h1 id="records-title">{brief ? t("records.here") : title}</h1>
      {list.data && <span className="count">{t("records.count", { count: total })}</span>}
    </div>
  );
  return (
    <section aria-labelledby={bare ? undefined : "records-title"}>
      {!brief && head}
      {onFilter && !brief ? (
        <RecordFilters value={given} onChange={onFilter} lead={<CrystalSelect />} />
      ) : (
        <div className="filters recfilters">
          <CrystalSelect />
        </div>
      )}
      {brief && (
        <Suspense fallback={<RegionState state="loading" />}>
          <About key={brief} crystal={brief} />
        </Suspense>
      )}
      {brief && !bare && head}
      {onFilter && chosen > 0 && (
        <ChoiceBar
          label={t("select.bar")}
          count={chosen}
          onClear={clear}
          deeds={[
            ...(canFile ? [{ id: "folder", label: t("select.move"), run: () => setMoving(true) }] : []),
            ...(canCrystal
              ? [{ id: "crystal", label: t("select.crystal"), run: () => setToCrystal(true) }]
              : []),
            { id: "export", label: t("select.export"), run: () => void refs().then(setExporting) },
            {
              id: "references",
              label: t("refs.title"),
              run: () => void refs().then((r) => references.open({ refs: r })),
            },
            ...(!all && chosen < total
              ? [{ id: "all", label: t("select.all", { count: total }), run: () => setAll(true) }]
              : []),
          ]}
        />
      )}
      {bare ? null : list.isPending ? (
        <RegionState state="loading" />
      ) : list.isError ? (
        <RegionState
          state="error"
          message={errorText(list.error, t("region.offline"))}
          retry={() => list.refetch()}
        />
      ) : items.length === 0 ? (
        <RegionState state="empty" text={hasFilter(filter) ? t("filters.empty") : t("records.empty")} />
      ) : (
        <>
          <ul className="rows">
            {items.map((r, i) => (
              <RecordRow
                key={r.ref}
                r={r}
                vocab={vocab.data}
                crystal={labels}
                selected={onFilter ? all || sel.has(r.ref) : undefined}
                onPick={onFilter ? (p) => pick(i, p) : undefined}
              />
            ))}
          </ul>
          {hasNextPage && (
            <div ref={end} className="rows__more">
              <Button variant="outline" isPending={isFetchingNextPage} onPress={() => void fetchNextPage()}>
                {isFetchingNextPage ? t("records.loading_more") : t("records.more")}
              </Button>
            </div>
          )}
        </>
      )}
      <MoveDialog
        current={null}
        open={moving}
        onClose={() => setMoving(false)}
        onMove={(to, name) => {
          moveMany(
            all ? () => allRecordRefs(folder, filter) : [...sel],
            to,
            t("folders.moved_many", {
              count: chosen,
              to: name,
            }),
          );
          clear();
        }}
      />
      {toCrystal && (
        <MoveCrystalDialog
          records={items.filter((r) => all || sel.has(r.ref))}
          count={chosen}
          refs={all ? () => allRecordRefs(folder, filter) : [...sel]}
          onClose={() => setToCrystal(false)}
          onMoved={clear}
        />
      )}
      <Window
        title={t("bundles.dialog")}
        isOpen={exporting != null}
        onOpenChange={(o) => !o && setExporting(null)}
      >
        {exporting && <ExportForm refs={exporting} />}
      </Window>
      {references.window}
    </section>
  );
}
