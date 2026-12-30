// One tree for filing a folder, filing records and choosing the place of a new record.
import { Button } from "@heroui/react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  Button as AriaButton,
  Input,
  SearchField,
  Tree,
  TreeItem,
  TreeItemContent,
} from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { openFolders } from "../../app/shell/folderTree";
import { widthNow } from "../../app/shell/width";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { sortCrystals } from "../crystals/choice";
import { Lit, marksOf } from "../find/lit";
import { useEnds } from "../find/parts";
import {
  findPlaces,
  leafOf,
  type Moving,
  moveCrystals,
  moveTree,
  type Place,
  pathsOf,
  visiblePlaces,
} from "./moveTree";
import { useDebounced } from "./Suggest";
import "./write.css";
import "./move.css";

interface Actions {
  placeTitle?: string;
  onClose: () => void;
  /** A move never changes the crystal. Only the place of a new record returns one. */
  onMove: (to: string | null, crystal?: string) => void;
}

export function MoveDialog({ of, ...actions }: Actions & { of: Moving | null }) {
  return of && <Destinations of={of} {...actions} />;
}

function Destinations({ of, placeTitle, onClose, onMove }: Actions & { of: Moving }) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLSpanElement>(null);
  const list = useQuery(q.crystals());
  const choosing = "place" in of;
  const available = moveCrystals(of, list.data?.crystals ?? []);
  const crystals = choosing ? sortCrystals(available, i18n.language) : available;
  const queries = crystals.map((c) => q.folders({ crystal: c.id }));
  if ("folder" in of) queries.push(q.folders());
  const trees = useQueries({ queries });
  const requests = [list, ...trees];
  const failed = requests.find((q) => q.isError);
  const waiting = requests.some((q) => q.isPending);
  const trouble = !!failed;
  const retry = () => {
    for (const q of requests) if (q.isError) void q.refetch();
  };
  useEffect(() => {
    if (!waiting && !trouble) return;
    const title = heading.current;
    const button = title?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[role="alert"] button');
    (button ?? title)?.focus({ preventScroll: true });
  }, [waiting, trouble]);
  const name = "folder" in of ? leafOf(of.folder.path) : "";
  const title = choosing
    ? (placeTitle ?? t("folders.write_to"))
    : "folder" in of
      ? t("folders.move_folder", { name })
      : of.records.length === 1 && of.records[0]?.label
        ? t("folders.move_one", { name: of.records[0].label })
        : t("folders.move_many", { count: of.records.length });
  const buttons = (submit?: () => void) => (
    <WindowFoot>
      <Button size="sm" variant="outline" onPress={onClose}>
        {t("folders.cancel")}
      </Button>
      <Button size="sm" isDisabled={!submit} onPress={submit}>
        {t(choosing ? "folders.choose" : "tree.move")}
      </Button>
    </WindowFoot>
  );
  const branches = crystals.map((crystal, i) => ({ crystal, folders: trees[i]?.data?.folders ?? [] }));
  const registry = new Set(pathsOf("folder" in of ? (trees.at(-1)?.data?.folders ?? []) : []));
  return (
    <Window
      className="modal move-window"
      title={
        <span ref={heading} className="mv__title" data-tip="" tabIndex={-1}>
          {title}
        </span>
      }
      onOpenChange={(open) => !open && onClose()}
    >
      {failed || waiting ? (
        <>
          {failed ? (
            <RegionState state="error" message={errorText(failed.error, t("region.offline"))} retry={retry} />
          ) : (
            <RegionState
              state="loading"
              skeleton={["6.5rem", "5rem", "8rem", "4.5rem"].map((width) => (
                <div key={width} className="mv__gray" aria-hidden="true">
                  <i />
                  <i style={{ width }} />
                </div>
              ))}
            />
          )}
          {buttons()}
        </>
      ) : (
        <Picker
          name={name}
          tree={moveTree(of, branches, registry, t("folders.unfiled"), openFolders())}
          buttons={buttons}
          take={(row) => {
            onClose();
            if (choosing) onMove(row.path || null, row.crystal);
            else onMove(row.path || null);
          }}
        />
      )}
    </Window>
  );
}

function Picker({
  name,
  tree,
  buttons,
  take,
}: {
  name: string;
  tree: ReturnType<typeof moveTree>;
  buttons: (submit?: () => void) => ReactNode;
  take: (row: Place) => void;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const typed = useRef({ at: 0, text: "" });
  const opened = useRef(false);
  const scrolled = useRef<string | null>(null);
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const [words, setWords] = useState("");
  const [folds, setFolds] = useState(tree.open);
  const [filtered, setFiltered] = useState<Set<string>>();
  const [choice, choose] = useState<string | null>();
  const search = words.trim() ? findPlaces(tree.roots, words) : null;
  const open = search ? (filtered ?? search.open) : folds;
  const roots = search?.roots ?? tree.roots;
  const rows = visiblePlaces(roots, open);
  const selected = choice === undefined ? (search ? search.chosen : tree.chosen) : choice;
  const chosen = rows.find((r) => r.id === selected && !r.why);
  const hit = rows.find((r) => search?.hits.has(r.id) && !r.why);
  const current = rows.find((r) => r.id === tree.current) ?? rows[0];
  const anchorId = (hit ?? current)?.id;
  const spoken = useDebounced(words, 400);
  const n = search?.hits.size ?? 0;
  useEnds(grid, false);

  const element = (row?: Place) =>
    row && grid.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.id)}"]`);
  // React Aria builds the collection before it mounts the rows. On a phone keep focus off the field meanwhile.
  useEffect(() => {
    if (opened.current) return;
    if (widthNow() !== "slim" && field.current) field.current.focus({ preventScroll: true });
    else if (anchor) anchor.focus({ preventScroll: true });
    else {
      grid.current?.closest('[role="dialog"]')?.querySelector<HTMLElement>(".mv__title")?.focus();
      return;
    }
    opened.current = true;
  }, [anchor]);
  useEffect(() => {
    if (!anchor || anchor.dataset.key !== anchorId || scrolled.current === words) return;
    scrolled.current = words;
    anchor.scrollIntoView?.({ block: words ? "nearest" : "center" });
  }, [anchor, anchorId, words]);

  const type = (value: string) => {
    // While letters filter the rows, the list only grows (move.css): the window does not jump.
    const list = grid.current;
    if (list) list.style.setProperty("--held", value.trim() ? `${list.offsetHeight}px` : "0px");
    setWords(value);
    setFiltered(undefined);
    choose(undefined);
  };
  const go = (row?: Place) => {
    if (!row) return;
    choose(row.why ? null : row.id);
    element(row)?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key;
    const target = e.target as HTMLElement;
    const inField = target === field.current;
    const at = rows.findIndex((r) => r.id === target.dataset.key);
    const row = rows[at];
    if (key === "Escape" && words) {
      type("");
      field.current?.focus();
    } else if (key === "Enter" && (inField || row)) {
      if (chosen && (inField || chosen === row)) take(chosen);
      else if (inField && search) go(hit);
    } else if (inField && key === "ArrowDown") go(search ? (hit ?? rows[0]) : (chosen ?? current));
    else if (!row) return;
    else if (key === "ArrowUp" && !at && field.current) field.current.focus();
    else if (key === "ArrowRight" && row.children.length && open.has(row.id)) go(row.children[0]);
    else if (key === "ArrowLeft" && (!row.children.length || !open.has(row.id))) {
      // React Aria takes focus to the parent but leaves the tick behind.
      go(rows.find((parent) => parent.children.includes(row)));
    } else if (key === " ") go(row);
    else if (key.length === 1) {
      if (field.current) {
        field.current.focus();
        type(words + key);
      } else {
        // Typeahead in the grid, like ←, would move only the focus.
        const now = Date.now();
        const before = now - typed.current.at < 600 ? typed.current.text : "";
        const text = before + key.toLocaleLowerCase();
        typed.current = { at: now, text };
        const start = before ? at : at + 1;
        const order = [...rows.slice(start), ...rows.slice(0, start)];
        go(order.find((r) => r.name.toLocaleLowerCase().startsWith(text)));
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  function draw(row: Place): ReactNode {
    const why = row.why === "here" ? t("folders.here") : row.why && t("folders.has_name", { name });
    const label = why ? `${row.name}, ${why}` : row.name;
    return (
      <TreeItem
        key={row.id}
        id={row.id}
        ref={row.id === anchorId ? setAnchor : undefined}
        className="mv__row"
        data-tip=""
        textValue={row.name}
        aria-label={label}
        isDisabled={!!why}
        render={(props, { isSelected }) => (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role of a row comes with props
          <div {...props} aria-selected={isSelected} aria-disabled={!!why || undefined} />
        )}
      >
        <TreeItemContent>
          {({ isExpanded, isSelected }) => (
            <>
              {row.children.length > 0 && (
                <AriaButton
                  slot="chevron"
                  className="mv__twist"
                  render={(props) => <button {...props} type="button" aria-labelledby={undefined} />}
                  aria-label={t(isExpanded ? "folders.collapse_folder" : "folders.expand_folder", {
                    name: row.name,
                  })}
                >
                  <Icon name="chev" size={13} />
                </AriaButton>
              )}
              <Icon name={row.icon} />
              <span className="mv__name" data-name>
                <Lit text={row.name} marks={search?.hits.has(row.id) ? marksOf(row.name, words) : []} />
              </span>
              {why && (
                <small className="mv__why">
                  {row.why === "taken" ? (
                    <>
                      <span>{why.slice(0, name.length + 1)}</span>
                      {why.slice(name.length + 1)}
                    </>
                  ) : (
                    why
                  )}
                </small>
              )}
              {isSelected && <Icon name="tick" className="mv__tick" />}
            </>
          )}
        </TreeItemContent>
        {row.children.map(draw)}
      </TreeItem>
    );
  }
  return (
    <>
      <div className="mv" data-many={tree.many || undefined} onKeyDownCapture={keys}>
        {tree.many && (
          <SearchField className="mv__find" aria-label={t("folders.find")} value={words} onChange={type}>
            <Icon name="search" />
            <Input className="fld" ref={field} placeholder={t("folders.find")} />
            {words && (
              <AriaButton className="iconbtn" aria-label={t("folders.wipe")} data-tip={t("folders.wipe")}>
                <Icon name="cross" />
              </AriaButton>
            )}
          </SearchField>
        )}
        <Tree
          ref={grid}
          className="mv__tree"
          aria-label={t("folders.to")}
          selectionMode="single"
          selectionBehavior="replace"
          disabledBehavior="selection"
          disallowEmptySelection
          escapeKeyBehavior="none"
          expandedKeys={open}
          onExpandedChange={(keys) => {
            const next = new Set([...keys].map(String));
            if (chosen && !visiblePlaces(roots, next).includes(chosen)) choose(null);
            if (search) setFiltered(next);
            else setFolds(next);
          }}
          selectedKeys={chosen ? [chosen.id] : []}
          onSelectionChange={(keys) => {
            if (keys !== "all") choose([...keys].map(String)[0] ?? null);
          }}
          renderEmptyState={() => <p className="mv__none">{t("folders.nothing")}</p>}
        >
          {roots.map(draw)}
        </Tree>
        {tree.none && <p className="mv__none">{t("folders.none_yet")}</p>}
        <span className="sr-only" aria-live="polite">
          {search && words === spoken && (n ? t("folders.found", { n }) : t("folders.nothing"))}
        </span>
      </div>
      {buttons(chosen && (() => take(chosen)))}
    </>
  );
}
