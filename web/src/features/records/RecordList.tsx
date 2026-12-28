import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { AWAY, q, type RecordFilter } from "../../api/queries";
import type { components } from "../../api/schema";
import { RECORD_MIME } from "../../app/shell/Library";
import { usePageMemory, usePagePlace } from "../../app/tabs/memory";
import { tabs } from "../../app/tabs/store";
import { ChoiceBar, type Deed } from "../../ui/ChoiceBar";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { IconButton, Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { openBehind, RowGrid, RowsWait } from "../../ui/RowGrid";
import { Window, WindowFoot } from "../../ui/Window";
import { ExportForm } from "../bundles/ExportForm";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { rememberCrystal, useCrystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { MoveCrystalDialog } from "../crystals/MoveCrystalDialog";
import { recordPath } from "../record/ref";
import { useReferenceWindow } from "../references/open";
import { linkState, writeGate } from "../team/state";
import { MoveDialog } from "../write/MoveDialog";
import { useMoveRecords } from "../write/move";
import { failed, remark } from "../write/submitQueue";
import { addTags, putAway } from "./listActions";
import { asRow, away, places, type Summary, subjects, useListRows, useRowNeeds } from "./listRows";
import { hasFilter, RecordFilters, TagFilter } from "./RecordFilters";
import "./records.css";

const About = lazy(() => import("../crystals/about/About").then((m) => ({ default: m.About })));

type Vocab = components["schemas"]["VocabEntry"][];

export { recordPath };

/** Подпись вида или класса словами, с заглавной буквы: в словарях ядра подписи строчные («факт»).
 * На языке интерфейса, иначе на другом (pickText); нет в словаре — код как есть. */
export function kindLabel(vocab: Vocab | undefined, code: string, lang: string) {
  const v = vocab?.find((x) => x.code === code);
  const text = pickText(v?.label, lang);
  return text ? text.charAt(0).toLocaleUpperCase(lang) + text.slice(1) : code;
}

export function SummaryRows({ items, vocab }: { items: Summary[]; vocab?: Vocab }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  return (
    <RowGrid
      links
      rows={items.map((r) => asRow(r, kindLabel(vocab, r.kind_or_class, lang), lang, true))}
      open={(row, props) => <Link {...recordPath(row.id)} {...props} />}
    />
  );
}

function RowMenu({ deeds, disabled }: { deeds: Deed[]; disabled: boolean }) {
  const { t } = useTranslation();
  return (
    <Dropdown>
      <Tip text={t("record.more")}>
        <Button isIconOnly isDisabled={disabled} size="sm" variant="ghost" aria-label={t("record.more")}>
          <Icon name="more" />
        </Button>
      </Tip>
      <Dropdown.Popover>
        <Dropdown.Menu onAction={(key) => deeds.find((d) => d.id === key)?.run()}>
          {deeds.map((d) => (
            <Dropdown.Item key={d.id} id={d.id} textValue={d.label}>
              <Label>{d.label}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

const FIRST = 40;
type WindowChoice = { mode: "tag" | "folder" | "crystal" | "export"; rows: Summary[]; built?: boolean };

export function RecordList({
  folder,
  title,
  filter: given = {},
  onFilter,
}: {
  folder: string | null;
  title: string;
  filter?: RecordFilter;
  onFilter?: (f: RecordFilter) => void;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const qc = useQueryClient();
  const { id, crystals, labels, ready } = useCrystal();
  const crystal = given.crystals?.length ? undefined : (given.crystal ?? id ?? undefined);
  const filter = { ...given, crystal };
  const vocab = useKindVocab(crystal ?? null);
  const { data: session } = useQuery(q.session());
  const person = !!session?.can_write && session.agent.startsWith("person:");
  const remote = crystals.find((c) => c.id === crystal)?.remote;
  const filtered = hasFilter(filter) || !!places(filter).length;
  const narrowed = !!folder || hasFilter(given) || given.author === "memory";
  const brief = !narrowed && remote && linkState(remote) === "off" ? crystal : null;
  const [shown, show] = usePageMemory("records.shown", FIRST);
  const [last, remember] = usePageMemory("records.row", "");
  const root = useRef<HTMLElement>(null);
  const highlight = useRef(last);
  const added = useRef<number | null>(null);
  const removed = useRef<number | null>(null);
  const start = useRef<HTMLButtonElement>(null);
  const [choosing, choose] = useState(false);
  const [selected, select] = useState(new Set<string>());
  const [all, selectAll] = useState("");
  const [dialog, open] = useState<WindowChoice | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const moveMany = useMoveRecords();
  const references = useReferenceWindow();
  const visit = tabs.slot(usePagePlace());
  const scope = JSON.stringify([visit, folder, filter]);
  const current = useRef(scope);
  current.current = scope;
  const pickedIn = useRef(scope);
  const checking = selected.size > 0 && pickedIn.current !== scope;
  const take = all === scope ? Infinity : shown;
  const list = useListRows(folder, filter, take, true, checking ? selected : undefined);
  const { items, total } = list;
  const waiting = list.waiting || (checking && list.isFetching);
  const empty = list.isSuccess && !waiting && !total && !filtered;
  // A folder with only put-away records still needs the way to bring them back.
  const gone = useListRows(folder, { author: filter.author, away: true }, 0, empty && !!onFilter);
  const blank = empty && !gone.total;
  const bare = !!brief && !total;
  const chosen = items.filter((r) => selected.has(r.ref));
  const rows = items.slice(0, shown);
  const review = person && !session?.off?.includes("review") && !!rows.length && !filter.away;
  const needs = useRowNeeds(folder, crystal, review);
  const need = (ref: string) => {
    const key = needs.get(ref);
    return key && t(key);
  };
  useEffect(() => {
    const pane = document.getElementById("main");
    const scroll = () => {
      const top = Math.max(pane?.scrollTop ?? 0, document.body.scrollTop);
      root.current?.querySelector(".page-head")?.toggleAttribute("data-scrolled", top > 10);
    };
    scroll();
    document.addEventListener("scroll", scroll, true);
    return () => document.removeEventListener("scroll", scroll, true);
  }, []);
  const leave = useCallback(() => {
    choose(false);
    select(new Set());
    selectAll("");
  }, []);
  // Keep the download window open for the file. The list takes focus once the window closes.
  const exported = useRef(false);
  useEffect(() => {
    if (dialog?.built) leave();
    if (!dialog && exported.current) root.current?.querySelector("h1")?.focus({ preventScroll: true });
    exported.current = !!dialog?.built;
  }, [dialog, leave]);
  const pick = useCallback((refs: Set<string>) => {
    choose(true);
    pickedIn.current = current.current;
    select(refs);
    selectAll("");
  }, []);
  const pickRow = (refs: Set<string>) => {
    if (list.isPlaceholderData || (checking && waiting)) return;
    pick(refs);
  };
  useEffect(() => {
    if (all && all !== scope) selectAll("");
    if (waiting || !list.isSuccess || current.current !== scope) return;
    pickedIn.current = scope;
    if (all === scope) pick(new Set(items.map((r) => r.ref)));
    else if (chosen.length < selected.size) select(new Set(chosen.map((r) => r.ref)));
  }, [waiting, list.isSuccess, all, scope, items, chosen, selected, pick]);
  useEffect(() => {
    if (!choosing) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || dialog) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      leave();
      start.current?.focus();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [choosing, dialog, leave]);
  useLayoutEffect(() => {
    const links = root.current?.querySelectorAll<HTMLAnchorElement>(".rowgrid__open");
    if (!links?.length || waiting) return;
    if (highlight.current) {
      const row = [...links].find((l) => l.parentElement?.dataset.row === highlight.current);
      if (row) {
        row.classList.add("record-list__return");
        row.focus({ preventScroll: true });
        highlight.current = "";
        remember("");
      }
    }
    if (added.current !== null && links[added.current]) {
      for (const link of [...links].slice(added.current)) link.classList.add("record-list__added");
      links[added.current]?.focus();
      added.current = null;
    }
    if (removed.current !== null && !list.isFetching) {
      links[Math.min(links.length - 1, removed.current)]?.focus({ preventScroll: true });
      removed.current = null;
    }
  });
  const action = {
    qc,
    t,
    restore: () => {
      if (current.current === scope && selected.size) pick(selected);
    },
    finish: () => {
      if (current.current !== scope) return;
      leave();
      open(null);
      root.current?.querySelector("h1")?.focus({ preventScroll: true });
    },
  };
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const readOnly = new Set(crystals.filter((c) => writeGate(c.remote).read).map((c) => c.id));
  const writable = (r: Summary) => !readOnly.has(r.crystal?.id ?? crystal ?? "");
  const onlyAway = !!filter.away || (!!filter.status?.length && filter.status.every((s) => AWAY.includes(s)));
  const deeds = (records: Summary[], single = false): Deed[] => {
    const refs = records.map((r) => r.ref);
    const own = ready && records.every((r) => crystals.some((c) => c.id === r.crystal?.id && !c.remote));
    const canEdit = person && ready && records.every(writable);
    const local = person && session?.local && !session.role && own;
    const out = records.length ? records.every(away) : onlyAway;
    const change = () =>
      void run(() =>
        putAway(refs, out, {
          ...action,
          finish: () => {
            if (single && current.current === scope) {
              removed.current = rows.findIndex((r) => r.ref === refs[0]);
            }
            action.finish();
          },
        }),
      );
    if (out) {
      const label = t(single ? "recordList.bringOne" : "recordList.bring");
      return local ? [{ id: "back", label, run: change }] : [];
    }
    if (records.some(away)) return [];
    const result: Deed[] = [];
    if (canEdit && !session?.off?.includes("folders_move")) {
      result.push({
        id: "folder",
        label: t("select.move"),
        run: () => open({ mode: "folder", rows: records }),
      });
    }
    if (canEdit && !session?.off?.includes("write")) {
      result.push({
        id: "tag",
        label: t("recordList.tag"),
        run: () => {
          setTags([]);
          open({ mode: "tag", rows: records });
        },
      });
    }
    if (!single) {
      result.push({
        id: "download",
        label: t("recordList.download"),
        run: () => open({ mode: "export", rows: records }),
      });
      result.push({
        id: "refs",
        label: t("recordList.refs"),
        run: () => {
          references.open({ refs });
          leave();
        },
      });
      if (person && own && crystals.filter((c) => !c.remote).length > 1) {
        result.push({
          id: "crystal",
          label: t("recordList.move"),
          run: () => open({ mode: "crystal", rows: records }),
        });
      }
    }
    if (local) {
      result.push({
        id: "put",
        label: t(single ? "recordList.putOne" : "recordList.put"),
        run: change,
      });
    }
    return result;
  };
  const forRow = (r: Summary): Deed[] => {
    const path = () => router.buildLocation(recordPath(r.ref)).href;
    return [
      {
        id: "open",
        label: t("recordList.open"),
        run: () => {
          openBehind(path(), r.label);
          remark(t("grid.opened", { title: r.label }));
        },
      },
      {
        id: "copy",
        label: t("record.copy_ref"),
        run: async () => {
          try {
            await navigator.clipboard.writeText(new URL(path(), location.href).href);
            remark(t("recordList.copied"));
          } catch {
            failed(t("record.copy_failed"));
          }
        },
      },
      ...deeds([r], true),
    ];
  };
  const locked = busy || waiting || !list.isSuccess || selected.size !== chosen.length;
  const choices = deeds(chosen).map((d) => ({
    ...d,
    disabled: locked || !chosen.length,
    overflow: d.id === "tag" || d.id === "download",
  }));
  const main = (d: Deed) => ["folder", "tag", "download", "back"].includes(d.id);
  const many: Deed = {
    id: "all",
    label: t("select.all", { count: total }),
    disabled: !total || locked || chosen.length === total,
    run: () => selectAll(scope),
  };
  const clear = () => {
    rememberCrystal(null);
    onFilter?.({ author: given.author === "memory" ? "memory" : undefined });
  };
  const create = () => navigate({ to: "/new", search: { folder: folder ?? "-", crystal } as never });
  const tools = onFilter && !brief && !blank;
  const targets = dialog?.rows ?? [];
  const refs = targets.map((r) => r.ref);
  return (
    <section className="record-list" ref={root} aria-labelledby={bare ? undefined : "records-title"}>
      {(!onFilter || brief) && (
        <div className="filters recfilters">
          <CrystalSelect />
        </div>
      )}
      {brief && (
        <Suspense fallback={<RegionState state="loading" />}>
          <About key={brief} crystal={brief} />
        </Suspense>
      )}
      {!bare && (
        <div className="page-head">
          <h1 id="records-title" tabIndex={-1}>
            {brief ? t("records.here") : title}
          </h1>
          {tools && (
            <RecordFilters
              folder={folder}
              value={filter}
              rows={rows}
              loading={waiting}
              onChange={(f) => {
                show(FIRST);
                onFilter?.(f);
              }}
            />
          )}
          {tools && (
            <IconButton
              ref={start}
              className="record-list__choose"
              icon={choosing ? "cross" : "choose"}
              label={t(choosing ? "select.clear" : "recordList.choose")}
              onPress={() => (choosing ? leave() : choose(true))}
            />
          )}
          {choosing ? (
            <ChoiceBar
              label={t("select.bar")}
              count={selected.size}
              prompt={t("recordList.prompt")}
              deeds={[...(chosen.length < total ? [many] : []), ...choices.filter(main)]}
              more={choices.filter((d) => !main(d))}
            />
          ) : (
            list.data && !blank && <span className="count">{t("records.count", { count: total })}</span>
          )}
        </div>
      )}
      {bare ? null : list.isError ? (
        <RegionState
          state="error"
          message={errorText(list.error, t("region.offline"))}
          retry={() => list.refetch()}
        />
      ) : waiting && !items.length ? (
        <RegionState state="loading" skeleton={<RowsWait />} />
      ) : !items.length ? (
        <RegionState
          state="empty"
          text={t(filtered ? "recordList.empty" : "recordList.blank")}
          action={
            filtered
              ? onFilter && { label: t("recordList.clear"), onPress: clear }
              : person
                ? { label: t("recordList.create"), onPress: create }
                : undefined
          }
        />
      ) : (
        <>
          <RowGrid
            aria-labelledby="records-title"
            rows={rows.map((r) => ({
              ...asRow(
                r,
                kindLabel(vocab.data, r.kind_or_class, i18n.language),
                i18n.language,
                !!subjects(filter).length,
              ),
              source: r,
              canDrag: !list.isPlaceholderData && writable(r) && !away(r),
              need: need(r.ref),
              mark: labels && r.crystal && (
                <span className="sr-only">
                  <CrystalLabel name={r.crystal.name} />
                </span>
              ),
            }))}
            selected={selected}
            choosing={choosing}
            onSelect={onFilter && pickRow}
            drag={
              person && ready && !onlyAway && !session?.off?.includes("folders_move")
                ? (r) => [{ [RECORD_MIME]: r.id, "text/plain": r.title }]
                : undefined
            }
            open={(r, props) => (
              <Link
                {...recordPath(r.id)}
                {...props}
                onClick={(e) => {
                  props.onClick(e);
                  if (!e.defaultPrevented && !e.ctrlKey && !e.metaKey) remember(r.id);
                }}
              />
            )}
            menu={onFilter && ((r) => <RowMenu deeds={forRow(r.source)} disabled={list.isPlaceholderData} />)}
          />
          {total > rows.length && (
            <div className="rows__more">
              <Button
                variant="ghost"
                isPending={waiting}
                onPress={() => {
                  added.current = rows.length;
                  show(shown + 50);
                }}
              >
                {t("recordList.more", { count: total - rows.length })}
                <Icon name="down" />
              </Button>
            </div>
          )}
        </>
      )}
      {dialog?.mode === "folder" && (
        <MoveDialog
          current={targets.length === 1 ? (targets[0]?.folder ?? null) : null}
          crystal={targets.length === 1 ? targets[0]?.crystal?.id : crystal}
          open
          onClose={() => open(null)}
          onMove={(to, name) => {
            moveMany(refs, to, t("recordList.moved", { name, count: refs.length }), action.restore);
            action.finish();
          }}
        />
      )}
      {dialog?.mode === "crystal" && (
        <MoveCrystalDialog
          records={targets}
          count={refs.length}
          refs={refs}
          onClose={() => open(null)}
          onMoved={action.finish}
          onUndo={action.restore}
        />
      )}
      {dialog?.mode === "tag" && (
        <Window title={t("recordList.tag")} onOpenChange={(o) => !o && open(null)}>
          <TagFilter value={tags} onChange={setTags} />
          <WindowFoot>
            <Button variant="ghost" onPress={() => open(null)}>
              {t("edit.cancel")}
            </Button>
            <Button
              isDisabled={!tags.length}
              isPending={busy}
              onPress={() =>
                void run(async () => {
                  await addTags(targets, tags, action);
                  open((current) => (current === dialog ? null : current));
                })
              }
            >
              {t("recordList.add")}
            </Button>
          </WindowFoot>
        </Window>
      )}
      <Window
        title={t("bundles.dialog")}
        isOpen={dialog?.mode === "export"}
        onOpenChange={(o) => !o && open(null)}
      >
        {dialog?.mode === "export" && (
          <ExportForm
            refs={refs}
            onBuilt={() => open((now) => (now === dialog ? { ...dialog, built: true } : now))}
          />
        )}
      </Window>
      {references.window}
    </section>
  );
}
