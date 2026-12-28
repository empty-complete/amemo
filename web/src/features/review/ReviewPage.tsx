import { Button } from "@heroui/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { ColumnGrip } from "../../ui/ColumnGrip";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { BatchAccept, type BatchDone, BatchUndo } from "./BatchAccept";
import { DuplicateScan } from "./DuplicateScan";
import { arrange, type Grouping, nextAfter } from "./groups";
import { type FilterChoice, QueueFilters } from "./QueueFilters";
import { QueueList } from "./QueueList";
import { RecPanel } from "./Recommendation";
import { ReviewItemPane } from "./ReviewItem";
import { aboutEdit, batchable, REASON_ICON, REASONS } from "./reasons";
import { type Outcome, useDecision, usePendingDecisions } from "./useDecision";
import { VerifyOffer } from "./VerifyOffer";
import "../record/record.css";
import "../write/write.css";
import "./review.css";

// дубликаты грузятся при первом показе: в основном куске их нет (бюджет size-limit)
const DuplicateDecide = lazy(() => import("./DuplicateDecide").then((m) => ({ default: m.DuplicateDecide })));
// дубликаты грузятся при первом показе: в основном куске их нет (бюджет size-limit)
const ClearPairs = lazy(() => import("./ClearPairs").then((m) => ({ default: m.ClearPairs })));

function inField(el: Element | null) {
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
}

type FolderNode = { path: string; name: string; children: FolderNode[] };
const flat = (fs: FolderNode[]): FolderNode[] => fs.flatMap((f) => [f, ...flat(f.children ?? [])]);

/** Проверка (разд. 5.7): очередь слева, пункт справа, решение внизу; клавиши J K Y N S, A — принять рекомендацию
 * Каталиста. Во вкладке «Ждут вас» пункты сгруппированы по причине (спецификация 2026-12-15, раздел 2). */
export function ReviewPage({
  itemId,
  query,
  reason,
  state = "open",
  group,
  object,
  about,
  who,
  crystal,
  folder,
}: {
  itemId?: string;
  query?: string;
  reason?: string;
  state?: "open" | "done";
  group?: "source" | "time" | "reason";
  object?: string;
  about?: string;
  crystal?: string;
  folder?: string;
  /** Вкладка: без значения — «Вам» (вопросы человеку), model — «Модели» (сравнит Каталист). */
  who?: "model";
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const list = useInfiniteQuery(
    q.reviewQueue({ state, reason, who, object, about, q: query, crystal, folder }),
  );
  const crystals = useQuery(q.crystals());
  const session = useQuery(q.session());
  const scanner = !!session.data?.can_write && !!session.data?.agent.startsWith("person:");
  const folderTree = useQuery(q.folders());
  const [batchFor, setBatchFor] = useState<string | null>(null);
  const [batchDone, setBatchDone] = useState<BatchDone | null>(null);
  const detail = useQuery({ ...q.reviewItem(itemId ?? ""), enabled: !!itemId });
  const pending = usePendingDecisions();
  const [note, setNote] = useState("");
  const [already, setAlready] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  // по причине — по умолчанию во вкладке «Ждут вас»; по времени и по документам — по выбору
  const grouping: Grouping = group ?? (state === "open" && who !== "model" ? "reason" : "time");
  const names = useMemo(
    // a group stands with its number: its name is in the plural
    () => ({ none: t("review.no_source"), reason: (r: string) => t(`review.rg.${r}`) }),
    [t],
  );
  const firstPage = list.data?.pages[0];
  const loaded = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const items = useMemo(() => loaded.filter((i) => !pending.has(i.id)), [loaded, pending]);
  const counts = firstPage?.counts;
  const total = Math.max(0, (counts?.total ?? 0) - (loaded.length - items.length));
  const stats = useQuery({ ...q.reviewStats(7), enabled: state === "open" });
  const verifier = stats.data?.verifier;
  // while the queue loads for a new filter, the last known facets stay: otherwise the «Документ» and «Объект» rows
  // leave the open «Фильтры» panel the moment one of them is chosen, and the next choice is gone with them
  const lastFacets = useRef(firstPage?.facets);
  if (firstPage?.facets) lastFacets.current = firstPage.facets;
  const facet = firstPage?.facets ?? lastFacets.current ?? { docs: [], about: [] };
  const reasonFacet = firstPage?.facets?.reasons ?? [];
  const totals = useMemo(() => Object.fromEntries(reasonFacet.map((r) => [r.key, r.count])), [reasonFacet]);
  const batches = reasonFacet.filter((r) => batchable(r.key) && r.batch > 0);
  const { ordered, rows } = useMemo(() => {
    // пропущенные — в конец, как раньше; группы и порядок — по выбору
    const rest = [...items.filter((i) => !skipped.has(i.id)), ...items.filter((i) => skipped.has(i.id))];
    return arrange(rest, grouping, names, totals);
  }, [items, skipped, grouping, names, totals]);
  const linked = detail.data?.item;
  const current =
    ordered.find((i) => i.id === itemId) ??
    (linked?.id === itemId &&
    linked &&
    !pending.has(linked.id) &&
    // чей это пункт, решает служба (дорожка), а не причина: открытый по ссылке показан в любой вкладке
    (state === "done" ? linked.state === "done" : ["claimed", "queued"].includes(linked.state))
      ? linked
      : null);
  const go = useCallback(
    (id: string | null, replace = false) =>
      id
        ? navigate({
            to: "/review/$itemId",
            params: { itemId: id },
            search: { q: query, reason, state, group, object, about, who, crystal, folder } as never,
            replace,
          })
        : navigate({
            to: "/review",
            search: { q: query, reason, state, group, object, about, who, crystal, folder } as never,
            replace,
          }),
    [navigate, query, reason, state, group, object, about, who, crystal, folder],
  );
  const onAlready = useCallback((who: string) => setAlready(t("review.already", { who })), [t]);
  const decide = useDecision(onAlready);

  // без выбранного пункта на широком экране открываем первый
  useEffect(() => {
    if (!itemId && ordered[0] && window.matchMedia?.("(min-width: 1100px)").matches) go(ordered[0].id, true);
  }, [itemId, ordered, go]);
  // другой пункт — чистая заметка
  // biome-ignore lint/correctness/useExhaustiveDependencies: сброс именно при смене пункта
  useEffect(() => setNote(""), [itemId]);

  const idx = current ? ordered.indexOf(current) : -1;
  const act = (outcome: Outcome) => {
    // пару «дубликат» решают «Объединить» и «Это разные», а не «верно / неверно»
    // a divergence is answered in its own merge step with the choices and what was shown: Y and N do nothing here
    if (!current || state === "done" || current.reason === "duplicate" || current.reason === "divergence")
      return;
    setAlready(null);
    // после решения — следующий пункт той же группы: документ разбирается подряд
    const n = nextAfter(ordered, current, grouping)?.id ?? null;
    decide(
      current.id,
      outcome,
      outcome === "confirmed" ? t("review.toast_confirmed") : t("review.toast_refuted"),
      note,
    );
    go(n);
  };
  // A — принять совет Каталиста по текущему пункту: решение то же, что Y или N, и с тем же окном отмены
  const take = () => {
    const rec = current?.recommendation;
    if (rec) act(rec.recommend === "accept" ? "confirmed" : "refuted");
  };
  const skip = () => {
    if (!current) return;
    setSkipped((s) => new Set(s).add(current.id));
    go(ordered[idx + 1]?.id ?? null);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || inField(document.activeElement)) return;
      const k = e.code;
      if (k === "KeyJ" || k === "KeyK") {
        e.preventDefault();
        const to = ordered[idx + (k === "KeyJ" ? 1 : -1)] ?? (idx < 0 ? ordered[0] : null);
        if (to) go(to.id);
      } else if (k === "KeyY") {
        e.preventDefault();
        act("confirmed");
      } else if (k === "KeyN") {
        e.preventDefault();
        e.stopImmediatePropagation();
        act("refuted");
      } else if (k === "KeyS") {
        e.preventDefault();
        skip();
      } else if (k === "KeyA" && current?.recommendation) {
        e.preventDefault();
        take();
      }
    };
    // захват: «N» здесь — «Отклонить», а не «новая запись» оболочки
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // a filter changes the list, not the open item: the page stays on its route, so the open «Фильтры» panel stays
  // open for the next choice (a move from /review/$itemId to /review mounted the page anew and closed it)
  const search = (patch: Record<string, string | undefined>) => {
    const next = { q: query, reason, state, group, object, about, who, crystal, folder, ...patch } as never;
    return itemId
      ? navigate({ to: "/review/$itemId", params: { itemId }, search: next })
      : navigate({ to: "/review", search: next });
  };
  // the search and one «Фильтры» button, as on the map: the choices (reason, crystal, folder, document, object, order)
  // open in a panel under it, so the column keeps its width on a phone
  const choices = [
    {
      key: "reason",
      label: t("review.reason"),
      value: reason ?? "",
      options: [
        { value: "", text: t("review.any_reason") },
        ...REASONS.map((r) => ({ value: r, text: t(`review.r.${r}`) })),
      ],
    },
    (crystals.data?.crystals.length ?? 0) > 1 && {
      key: "crystal",
      label: t("review.crystal"),
      value: crystal ?? "",
      options: [
        { value: "", text: t("review.all_crystals") },
        ...(crystals.data?.crystals ?? []).map((c) => ({ value: c.id, text: c.name })),
      ],
    },
    (folderTree.data?.folders.length ?? 0) > 0 && {
      key: "folder",
      label: t("review.folder"),
      value: folder ?? "",
      options: [
        { value: "", text: t("review.all_folders") },
        ...flat((folderTree.data?.folders ?? []) as FolderNode[]).map((f) => ({
          value: f.path,
          text: f.path,
        })),
      ],
    },
    facet.docs.length > 0 && {
      key: "object",
      label: t("review.doc"),
      value: object ?? "",
      options: [
        { value: "", text: t("review.all_docs") },
        ...facet.docs.map((d) => ({
          value: d.key,
          text: `${d.key === "-" ? names.none : d.name} · ${d.count}`,
        })),
      ],
    },
    facet.about.length > 0 && {
      key: "about",
      label: t("review.about_f"),
      value: about ?? "",
      options: [
        { value: "", text: t("review.all_about") },
        ...facet.about.map((d) => ({ value: d.key, text: `${d.name} · ${d.count}` })),
      ],
    },
    {
      key: "group",
      label: t("review.grouping"),
      value: group ?? "",
      options: [
        { value: "", text: t("review.by_default") },
        { value: "reason", text: t("review.by_reason") },
        { value: "time", text: t("review.by_time") },
        { value: "source", text: t("review.by_source") },
      ],
    },
  ].filter((c): c is FilterChoice => !!c);
  const filters = (
    <div className="rfilters">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get("q");
          search({ q: typeof value === "string" ? value.trim() || undefined : undefined });
        }}
      >
        <input
          key={query ?? ""}
          defaultValue={query}
          name="q"
          type="search"
          className="fld"
          aria-label={t("review.find")}
          placeholder={t("review.find")}
        />
      </form>
      <QueueFilters
        choices={choices}
        onChange={(key, value) => search({ [key]: value || undefined })}
        onReset={() => search(Object.fromEntries(choices.map((c) => [c.key, undefined])))}
      />
    </div>
  );
  return (
    <div className="review" data-item={itemId ? true : undefined}>
      <section className="review__list" aria-labelledby="review-title">
        <ColumnGrip name="--review-w" label={t("review.width")} min={280} max={720} initial={380} />
        <div className="review__top">
          <h1 id="review-title" className="review__h">
            {t("review.title")}
            {list.data && <span className="count">{total}</span>}
          </h1>
          {/* найти дубликаты может человек с правом записи: читателю сервера команды обход откажет (M16) */}
          {state === "open" && who !== "model" && scanner && <DuplicateScan />}
        </div>
        <div className="rtabs" role="tablist" aria-label={t("review.tabs")}>
          <button
            type="button"
            role="tab"
            aria-selected={state === "open" && who !== "model"}
            className="rtab"
            onClick={() => search({ state: "open", who: undefined })}
          >
            {t("review.tab_you")}
            {state === "open" && <span className="count">{counts?.person ?? 0}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={state === "open" && who === "model"}
            className="rtab"
            onClick={() => search({ state: "open", who: "model" })}
          >
            {t("review.tab_model")}
            {state === "open" && <span className="count">{counts?.model ?? 0}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={state === "done"}
            className="rtab"
            onClick={() => search({ state: "done", who: undefined })}
          >
            {t("review.done")}
          </button>
        </div>
        {state === "open" && who === "model" && (
          <p className="muted review__intro">
            {verifier?.last_at
              ? t("review.model_last", {
                  when: new Date(verifier.last_at).toLocaleString(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                  count: verifier.decided ?? 0,
                })
              : t("review.model_never")}
          </p>
        )}
        {filters}
        {/* the blocks over the queue and the queue scroll together: an opened block never takes the queue away */}
        <div className="review__flow">
          {state === "open" && <VerifyOffer />}
          {state === "open" && who !== "model" && batches.length > 0 && (
            <fieldset className="rbatchbar">
              <legend className="rbatchbar__lead">
                <Icon name="crystal" size={12} />
                {t("review.batch_group")}
              </legend>
              {batches.map((b) => (
                <button
                  key={b.key}
                  type="button"
                  className="rbatchbtn"
                  data-tip={t("review.batch_hint")}
                  aria-label={t("review.batch_in", { reason: t(`review.rg.${b.key}`), n: b.batch })}
                  onClick={() => setBatchFor(b.key)}
                >
                  <Icon name={REASON_ICON[b.key]} size={12} />
                  <span className="rbatchbtn__text">{t(`review.rg.${b.key}`)}</span>
                  <span className="count">{b.batch}</span>
                </button>
              ))}
            </fieldset>
          )}
          {batchDone && <BatchUndo done={batchDone} onClose={() => setBatchDone(null)} />}
          {batchFor && (
            <BatchAccept
              reason={batchFor}
              crystal={crystal}
              folder={folder}
              onClose={() => setBatchFor(null)}
              onDone={(done) => {
                setBatchFor(null);
                setBatchDone(done);
              }}
            />
          )}
          {state === "open" && who !== "model" && (
            <Suspense fallback={null}>
              <ClearPairs />
            </Suspense>
          )}
          {list.isPending ? (
            <RegionState state="loading" />
          ) : list.isError ? (
            <RegionState
              state="error"
              message={errorText(list.error, t("region.offline"))}
              retry={() => list.refetch()}
            />
          ) : ordered.length === 0 ? (
            <RegionState
              state="empty"
              text={
                state === "done"
                  ? t("review.empty_done")
                  : who === "model"
                    ? t("review.empty_model")
                    : t("review.empty_you")
              }
            />
          ) : (
            <QueueList rows={rows} grouping={grouping} selected={itemId ?? null} onSelect={(id) => go(id)} />
          )}
          {list.hasNextPage && (
            <Button
              variant="outline"
              size="sm"
              className="review__more"
              isPending={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            >
              {list.isFetchingNextPage ? t("records.loading_more") : t("records.more")}
            </Button>
          )}
        </div>
      </section>
      <section className="review__item" aria-label={current?.label ?? t("review.pick")}>
        {/* строка статуса всегда на месте: сетка «статус · пункт · решение» не сдвигается */}
        <p className="pending review__status" role="status">
          {already}
        </p>
        {itemId ? (
          <>
            <div className="review__scroll">
              <ReviewItemPane
                key={itemId}
                id={itemId}
                onBack={() => go(null)}
                advice={
                  state !== "done" && current ? <RecPanel rec={current.recommendation} onTake={take} /> : null
                }
              />
            </div>
            {state !== "done" && current?.reason === "duplicate" && (
              <Suspense fallback={null}>
                <DuplicateDecide
                  itemId={current.id}
                  onSkip={skip}
                  onDone={(text) => {
                    setAlready(text);
                    // /review is another route: leaving for it would drop the line that says what was done, so the
                    // last pair of the queue stays open under that line
                    const next = nextAfter(ordered, current, grouping)?.id;
                    if (next) go(next);
                  }}
                />
              </Suspense>
            )}
            {state !== "done" && current?.reason === "divergence" && (
              <div className="decide">
                <Button variant="ghost" onPress={skip} aria-label={t("review.skip_k")}>
                  {t("review.skip")}
                </Button>
              </div>
            )}
            {state !== "done" &&
              current &&
              current.reason !== "duplicate" &&
              current.reason !== "divergence" && (
                <fieldset className="decide">
                  <legend className="sr-only">{t("review.title")}</legend>
                  <input
                    className="fld decide__note"
                    aria-label={t("review.note")}
                    placeholder={t("review.note_ph")}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                  <Button
                    variant="ghost"
                    onPress={skip}
                    aria-label={t("review.skip_k")}
                    aria-describedby="after-skip"
                  >
                    {t("review.skip")}
                  </Button>
                  <Button
                    variant="outline"
                    onPress={() => act("refuted")}
                    aria-label={t("review.refute_k")}
                    aria-describedby="after-refute"
                  >
                    {t("review.refute")}
                  </Button>
                  <Button
                    className="pillbtn"
                    onPress={() => act("confirmed")}
                    aria-label={t("review.confirm_k")}
                    aria-describedby="after-confirm"
                  >
                    {t("review.confirm")}
                  </Button>
                  {/* what each button does, for a screen reader: the buttons themselves say it on the screen */}
                  <ul className="sr-only">
                    <li id="after-confirm">
                      {aboutEdit(current.reason) ? t("review.after_confirm_edit") : t("review.after_confirm")}
                    </li>
                    <li id="after-refute">
                      {aboutEdit(current.reason) ? t("review.after_refute_edit") : t("review.after_refute")}
                    </li>
                    <li id="after-skip">{t("review.after_skip")}</li>
                  </ul>
                </fieldset>
              )}
          </>
        ) : (
          ordered.length > 0 && <p className="muted review__pick">{t("review.pick")}</p>
        )}
      </section>
    </div>
  );
}
