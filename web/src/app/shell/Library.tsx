import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  type CSSProperties,
  createContext,
  type HTMLAttributes,
  type KeyboardEvent,
  lazy,
  type MouseEvent,
  type RefObject,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { type DropItem, type TextDropItem, useDrag, useDrop } from "react-aria";
import { useTranslation } from "react-i18next";
import { useAuthNeeded } from "../../api/auth";
import { folderApi } from "../../api/folders";
import { q, type TreeAuthor } from "../../api/queries";
import type { components } from "../../api/schema";
import { type Crystal, rememberCrystal, sortCrystals, useCrystal } from "../../features/crystals/choice";
import { DraftsEntry } from "../../features/drafts/DraftsEntry";
import { useTypedTitles } from "../../features/drafts/typedTitles";
import { recordPath } from "../../features/record/ref";
import { useReferenceWindow } from "../../features/references/open";
import { crystalPage } from "../../features/settings/places";
import { settingsWindow } from "../../features/settings/store";
import { useOff } from "../../features/team/off";
import { type LinkState, LOOK, linkState } from "../../features/team/state";
import { stateText } from "../../features/team/words";
import { cachedRecords, useMoveRecord, useMoveRecords } from "../../features/write/move";
import { type FolderAt, fits, folderReason, leafOf, type Move, pathsOf } from "../../features/write/moveTree";
import { failed } from "../../features/write/submitQueue";
import { Unfold } from "../../ui/Fold";
import { Icon, type IconName } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { Swap } from "../../ui/motion/Swap";
import { Wait } from "../../ui/motion/Wait";
import { useFamily } from "../../ui/useFamily";
import { shortcuts } from "../shortcuts";
import { recordMark } from "../tabs/names";
import { linkBeside } from "../tabs/openBeside";
import { asksMenu, atButton, FrameMenu, type MenuPlace, type MenuRows, underRow } from "./FrameMenu";
import { foldColumn } from "./fold";
import { useFolderMove, wordsOf } from "./folderMove";
import {
  collapseAll,
  folderMaker,
  setFolderOpen,
  treeAuthor,
  treePick,
  useLibraryAuthor,
  useOpen,
  useTreePick,
  writersOf,
} from "./folderTree";
import { menuStore } from "./menu";
import { sidebarStore } from "./sidebarRail";
import { inApp } from "./WindowControls";
import { widthNow } from "./width";

const TreeDialogs = lazy(() => import("./TreeDialogs"));

type Folder = components["schemas"]["Folder"];
type Summary = components["schemas"]["RecordSummary"];

/** What the tree below shows: one crystal's records (null — every crystal), whose records (the author choice;
 * «Все» and «Каталист» leave out Catalyst's own notes: they have a node of their own), and how deep it stands. */
type TreeViewState = { crystal: string | null; author: TreeAuthor; depth: number };
const TreeView = createContext<TreeViewState>({ crystal: null, author: "library", depth: 0 });
/** The address of a folder's or a crystal's list from the tree. */
const listSearch = (view: Pick<TreeViewState, "crystal" | "author">, folder?: string) => ({
  ...(folder ? { folder } : {}),
  ...(view.crystal ? { crystal: view.crystal } : {}),
  ...(view.author !== "library" ? { author: view.author } : {}),
});
/** Whether a choice of authors takes in Catalyst: his own notes then have their row. */
const withKeeper = (writers: readonly string[]) => !writers.length || writers.includes("keeper");
/** Every level of the tree stands 20 px deeper (sidebar.css). */
const deep = (depth: number) => ({ "--d": depth }) as CSSProperties;

export const RECORD_MIME = "application/x-amemo-ref";
const FOLDER_MIME = "application/x-amemo-folder";
/** The folder under the hand: a row asks where it comes from before the drop says it. */
let hand: FolderAt | null = null;
/** A long press of a finger opens the menu of a row, so there nothing is dragged. */
const byFinger = () => window.matchMedia("(pointer: coarse)").matches;

/** Numbers of the column: thousands with a thin space that does not break; nothing is written for zero. */
function useNumber() {
  const { i18n } = useTranslation();
  return (n: number | undefined) => (n ? n.toLocaleString(i18n.language).replace(/\u00a0/g, "\u202f") : "");
}

/** What a menu of the library speaks of. */
type MenuOf =
  | { on: "library" }
  | { on: "crystal"; c: Crystal }
  | { on: "folder"; f: Folder; crystal: string | null }
  | { on: "records"; refs: string[] };
type Ask = (place: MenuPlace, of: MenuOf) => void;
/** The menu of a row, also over its arrow and its tick: the right button, a long press, Shift+F10 and the key of the
 * menu. */
const menuProps = (open: (place: MenuPlace) => void): HTMLAttributes<HTMLElement> => ({
  onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (!asksMenu(e) || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    e.stopPropagation();
    open(underRow(e));
  },
  onContextMenu(e: MouseEvent<HTMLElement>) {
    e.preventDefault();
    e.stopPropagation();
    open(underRow(e));
  },
});

/** What is typed in place: another name of a folder, or a new folder inside it (path null — at the top). */
type Edit = { path: string | null; crystal: string | null; mode: "rename" | "child" };
/** What the tree does to folders; without take a person here cannot move them. */
interface Deeds {
  edit: Edit | null;
  setEdit: (e: Edit | null) => void;
  ask: Ask;
  rename: (at: FolderAt, name: string) => Promise<void>;
  create: (parent: string, name: string) => Promise<void>;
  take?: (at: FolderAt, parent: string) => void;
}

/** The name of a folder, typed where it stands. Enter and a press elsewhere take it, Esc and an empty name take the
 * field away. A name that is refused is told by a message: after Enter the field stays with its text selected. */
function FolderField({
  initial = "",
  label,
  onDone,
  onClose,
}: {
  initial?: string;
  label: string;
  onDone: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState(initial);
  // taken, given up or on its way: what comes after that is no new answer
  const over = useRef(false);
  const close = () => {
    over.current = true;
    onClose();
  };
  async function take(input: HTMLInputElement, left: boolean) {
    if (over.current) return;
    const name = typed.trim().normalize("NFC");
    if (!name || name === initial) return close();
    over.current = true;
    try {
      await onDone(name);
      onClose();
    } catch (e) {
      failed(wordsOf(e));
      if (left || document.activeElement !== input) return onClose();
      over.current = false;
      input.select();
    }
  }
  return (
    <input
      className="fld fname"
      // biome-ignore lint/a11y/noAutofocus: the field came by «Новая папка» or «Переименовать»
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      aria-label={label}
      value={typed}
      onChange={(e) => setTyped(e.target.value)}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") close();
        else void take(e.currentTarget, false);
      }}
      onBlur={(e) => {
        // another window came to the front: the field keeps its place and the text
        if (document.activeElement !== e.currentTarget) void take(e.currentTarget, true);
      }}
    />
  );
}

/** Ссылки записей дерева сверху вниз — для Shift-диапазона. */
const treeOrder = () =>
  [...document.querySelectorAll<HTMLElement>(".library [data-ref]")].map((el) => el.dataset.ref ?? "");

/** Перенос в папку или на верхний уровень: целая ветка (только в своём кристалле), одна запись или выбранные. */
function useTreeDrop(
  ref: RefObject<HTMLElement | null>,
  to: string | null,
  take?: (at: FolderAt) => boolean,
  onFolder?: (at: FolderAt, parent: string) => void,
) {
  const qc = useQueryClient();
  const move = useMoveRecord();
  const moveMany = useMoveRecords();
  return useDrop({
    ref,
    getDropOperation: (types) => {
      if (types.has(FOLDER_MIME)) return hand && take?.(hand) ? "move" : "cancel";
      return types.has(RECORD_MIME) ? "move" : "cancel";
    },
    async onDrop(e) {
      const at = hand;
      if (e.items.some((it) => it.kind === "text" && it.types.has(FOLDER_MIME))) {
        if (at) onFolder?.(at, to ?? "");
        return;
      }
      const refs = await Promise.all(
        (e.items as DropItem[])
          .filter((it): it is TextDropItem => it.kind === "text" && it.types.has(RECORD_MIME))
          .map((it) => it.getText(RECORD_MIME)),
      );
      const records = cachedRecords(qc, refs, true);
      const [one] = records;
      if (records.length === 1 && one) move(one, to);
      else if (records.length > 1) {
        moveMany(records, to);
        treePick.clear();
      }
    },
  });
}

/** Запись в дереве: щелчок открывает её. Выбирают отметкой у строки, пробелом и Shift (диапазон); меню говорит о
 * выбранных, если строка среди них, иначе о ней одной. Строку или все выбранные можно перетащить в папку. */
function TreeRecord({
  r,
  mark,
  depth,
  picked,
  ask,
}: {
  r: Summary;
  /** For the tab it is opened in. */
  mark: IconName;
  depth: number;
  picked: boolean;
  ask: Ask;
}) {
  const { t } = useTranslation();
  const path = useRouterState({ select: (st) => st.location.pathname });
  const { dragProps, isDragging } = useDrag({
    isDisabled: byFinger(),
    getItems: () => {
      const sel = treePick.get();
      const refs = sel.has(r.ref) ? [...sel] : [r.ref];
      return refs.map((ref) => ({ [RECORD_MIME]: ref, "text/plain": ref === r.ref ? r.label : ref }));
    },
    // щелчок и клавиши по строке — открыть запись, а не начать перетаскивание с клавиатуры (иначе следующий
    // щелчок отменяет перетаскивание); мышью строку тянут как раньше, с клавиатуры — «Перенести в папку»
    hasDragButton: true,
  });
  const menu = menuProps((place) => {
    // a finger has no other way to choose several
    if (byFinger() && !treePick.get().has(r.ref)) treePick.toggle(r.ref);
    const sel = treePick.get();
    ask(place, { on: "records", refs: sel.has(r.ref) ? [...sel] : [r.ref] });
  });
  const range = () => treePick.range(r.ref, treeOrder(), { from: path.split("/").pop() ?? null });
  return (
    <li
      {...dragProps}
      {...menu}
      className="folder-row"
      style={deep(depth)}
      data-dragging={isDragging || undefined}
      data-ref={r.ref}
      data-picked={picked || undefined}
    >
      <button
        type="button"
        className="ftick"
        tabIndex={-1}
        aria-pressed={picked}
        aria-label={t("select.one", { what: r.label })}
        onClick={(e) => (e.shiftKey ? range() : treePick.toggle(r.ref))}
      >
        <Icon name="tick" />
      </button>
      <Link
        className="frec"
        {...recordPath(r.ref)}
        data-mark={mark}
        aria-current={path.endsWith(`/${r.ref}`) ? "page" : undefined}
        aria-keyshortcuts="Shift+F10 Space"
        data-tip=""
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          if (e.shiftKey) {
            e.preventDefault();
            range();
          } else treePick.set([], r.ref);
        }}
        onKeyDown={(e) => {
          if (e.key !== " ") return;
          e.preventDefault();
          treePick.toggle(r.ref);
        }}
      >
        <Icon name="file" />
        <span data-name>{r.label}</span>
      </Link>
    </li>
  );
}

/** Pale rows while the first answer is awaited. */
function GreyRows({ count, depth }: { count: number; depth: number }) {
  const { t } = useTranslation();
  return (
    <Wait className="fgrey" style={deep(depth)} role="status" aria-label={t("region.loading")}>
      {["62%", "46%", "71%", "54%"].slice(0, count).map((width) => (
        <i key={width}>
          <b style={{ width }} />
        </i>
      ))}
    </Wait>
  );
}

/** Записи раздела без вложенных папок (они стоят своими ветками), новейшие сверху; остальные — на странице папки.
 * folder «-» — записи без папки, они стоят под папками. */
function TreeRecords({ folder, depth, ask }: { folder: string; depth: number; ask: Ask }) {
  const { t } = useTranslation();
  const number = useNumber();
  const view = useContext(TreeView);
  const list = useQuery(q.treeRecords(folder, { crystal: view.crystal ?? undefined, author: view.author }));
  const picked = useTreePick();
  const family = useFamily();
  const titled = useTypedTitles();
  if (list.isPending) return folder === "-" ? null : <GreyRows count={1} depth={depth} />;
  const items = list.data?.items.map(titled) ?? [];
  if (!items.length) return null;
  const more = (list.data?.total ?? items.length) - items.length;
  return (
    <ul className="frecs">
      {items.map((r) => (
        <TreeRecord
          key={r.ref}
          r={r}
          mark={recordMark(r.kind_or_class, family(r.kind_or_class))}
          depth={depth}
          picked={picked.has(r.ref)}
          ask={ask}
        />
      ))}
      {more > 0 && (
        <li className="folder-row" style={deep(depth)}>
          <Link
            className="fmore"
            to="/records"
            search={listSearch(view, folder) as never}
            data-title={folder === "-" ? t("folders.unfiled") : leafOf(folder)}
          >
            <span>{t("tree.more", { n: number(more) })}</span>
          </Link>
        </li>
      )}
    </ul>
  );
}

/** What a press opens and closes in the tree moves; what stands open when its rows arrive is just there. */
function usePressed(toggle: () => void) {
  const pressed = useRef(false);
  const press = () => {
    pressed.current = true;
    toggle();
  };
  return [pressed, press] as const;
}

/** The arrow before the icon of a row that holds others; without it its place is empty, the names keep one edge. */
function Twist({ name, open, onPress }: { name: string; open: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="ftoggle"
      aria-label={t(open ? "folders.collapse_folder" : "folders.expand_folder", { name })}
      aria-expanded={open}
      onClick={onPress}
    >
      <Icon name="chev" className="ftoggle__chev" />
    </button>
  );
}

function FolderItem({ f, deeds }: { f: Folder; deeds: Deeds }) {
  const { t } = useTranslation();
  const number = useNumber();
  const view = useContext(TreeView);
  const { crystal, depth } = view;
  const { edit, setEdit, ask, take } = deeds;
  const [open, toggle] = useOpen(f.path);
  const [pressed, press] = usePressed(toggle);
  const ref = useRef<HTMLLIElement>(null);
  const at: FolderAt = { path: f.path, crystal };
  const { dropProps, isDropTarget } = useTreeDrop(
    ref,
    f.path,
    (from) => !!take && from.crystal === crystal && fits(from.path, f.path),
    take,
  );
  const { dragProps } = useDrag({
    isDisabled: !take || byFinger(),
    hasDragButton: true,
    getItems: () => [{ [FOLDER_MIME]: f.path }],
    getAllowedDropOperations: () => ["move"],
    onDragStart: () => {
      hand = at;
    },
    onDragEnd: () => {
      hand = null;
    },
  });
  const mode = edit?.path === f.path && edit.crystal === crystal ? edit.mode : "idle";
  // counts are nested: the folder's own records are what its subfolders do not hold
  const own = f.count - f.children.reduce((n, c) => n + c.count, 0);
  // a folder with nothing inside cannot be expanded; one that became empty collapses. A folder marked open before
  // its contents arrive (a branch just moved into it) waits for them instead of losing its open state.
  const expandable = f.children.length > 0 || own > 0;
  const shown = open && expandable;
  const had = useRef(expandable);
  useEffect(() => {
    if (had.current && !expandable && mode !== "child") setFolderOpen(f.path, false);
    had.current = expandable;
  }, [expandable, mode, f.path]);
  return (
    <li ref={ref} {...dropProps} data-drop={isDropTarget || undefined}>
      <div
        {...menuProps((place) => ask(place, { on: "folder", f, crystal }))}
        className="folder-row"
        style={deep(depth)}
      >
        {expandable && <Twist name={f.name} open={shown} onPress={press} />}
        {mode === "rename" ? (
          <FolderField
            initial={f.name}
            label={t("folders.rename")}
            onDone={(name) => deeds.rename(at, name)}
            onClose={() => setEdit(null)}
          />
        ) : (
          <Link
            {...dragProps}
            to="/records"
            search={listSearch(view, f.path) as never}
            data-folder-path={f.path}
            data-crystal={crystal ?? ""}
            aria-keyshortcuts="Shift+F10"
            data-tip=""
          >
            <Icon name="folder" />
            <span data-name>{f.name}</span>{" "}
            {f.count > 0 && (
              <span className="n">
                <Swap>{number(f.count)}</Swap>
              </span>
            )}
          </Link>
        )}
      </div>
      <TreeView.Provider value={{ ...view, depth: depth + 1 }}>
        <Unfold open={shown || mode === "child"} still={!pressed.current}>
          {((shown && f.children.length > 0) || mode === "child") && (
            <ul>
              {mode === "child" && <NewFolder parent={f.path} depth={depth + 1} deeds={deeds} />}
              {(shown ? f.children : []).map((c) => (
                <FolderItem key={c.path} f={c} deeds={deeds} />
              ))}
            </ul>
          )}
          {shown && own > 0 && <TreeRecords folder={f.path} depth={depth + 1} ask={ask} />}
        </Unfold>
      </TreeView.Provider>
    </li>
  );
}

function NewFolder({ parent, depth, deeds }: { parent: string; depth: number; deeds: Deeds }) {
  const { t } = useTranslation();
  return (
    <li className="folder-row" style={deep(depth)}>
      <FolderField
        label={t("folders.new_name")}
        onDone={(name) => deeds.create(parent, name)}
        onClose={() => deeds.setEdit(null)}
      />
    </li>
  );
}

/** A crystal at the top of the tree when there are several: its folders and its records without a folder inside.
 * Its name opens its records and makes it the crystal looked at (the switcher on the screens is the same state), never
 * the place of new thoughts; a cloud crystal carries the state of its exchange when the service gives one. */
function CrystalBranch({
  c,
  current,
  author,
  deeds,
}: {
  c: Crystal;
  current: boolean;
  author: TreeAuthor;
  deeds: Deeds;
}) {
  const number = useNumber();
  const { edit, ask, take } = deeds;
  const [open, toggle] = useOpen(`crystal:${c.id}`);
  const [pressed, press] = usePressed(toggle);
  const row = useRef<HTMLDivElement>(null);
  // the way out of a folder: a nested one put on the row of its crystal goes to the top
  const { dropProps, isDropTarget } = useTreeDrop(
    row,
    null,
    (from) => !!take && from.crystal === c.id && fits(from.path, ""),
    take,
  );
  // Catalyst's crystal holds nothing but his own notes: its row stands for all of them
  const notes = c.purpose === "catalyst" && withKeeper(writersOf(author));
  const view: TreeViewState = notes
    ? { crystal: null, author: "memory", depth: 1 }
    : { crystal: c.id, author, depth: 1 };
  const tree = useQuery(q.folders({ crystal: view.crystal, author: view.author }));
  const folders = notes ? [] : (tree.data?.folders ?? []);
  const adding = edit?.mode === "child" && edit.path === null && c.main;
  const expandable = folders.length > 0 || !!tree.data?.unfiled;
  const shown = (open && expandable) || adding;
  const state = c.remote ? linkState(c.remote) : null;
  return (
    <li className="crystal-branch" data-drop={isDropTarget || undefined}>
      <div
        ref={row}
        {...dropProps}
        {...menuProps((place) => ask(place, { on: "crystal", c }))}
        className="folder-row"
        style={deep(0)}
      >
        {expandable && <Twist name={c.name} open={shown} onPress={press} />}
        <Link
          to="/records"
          search={listSearch(view) as never}
          activeOptions={{ exact: true }}
          aria-current={current ? "true" : undefined}
          aria-keyshortcuts="Shift+F10"
          data-mark={c.remote ? "cloud" : "crystal"}
          data-tip=""
          onClick={(e) => {
            // opened beside, it is only an address
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) rememberCrystal(c.id);
          }}
        >
          <Icon name={c.remote ? "cloud" : "crystal"} />
          <span data-name>{c.name}</span>
          {state && (
            <>
              {" "}
              <SyncMark state={state} />
            </>
          )}{" "}
          {!!tree.data?.total && (
            <span className="n">
              <Swap>{number(tree.data.total)}</Swap>
            </span>
          )}
        </Link>
      </div>
      <TreeView.Provider value={view}>
        <Unfold open={shown} still={!pressed.current}>
          {(adding || folders.length > 0) && (
            <ul>
              {adding && <NewFolder parent="" depth={1} deeds={deeds} />}
              {folders.map((f) => (
                <FolderItem key={f.path} f={f} deeds={deeds} />
              ))}
            </ul>
          )}
          <TreeRecords folder="-" depth={1} ask={ask} />
        </Unfold>
      </TreeView.Provider>
    </li>
  );
}

/** The exchange state of a cloud crystal, the same icon and sentence as the switcher and the settings (linkState):
 * a check only when everything is sent. It stands after the name, so a long cut name never hides it; it sits inside
 * the crystal's link, so its words join the link's accessible name and show as its hint. */
function SyncMark({ state }: { state: LinkState }) {
  const { t } = useTranslation();
  const [icon, tone] = LOOK[state];
  const text = stateText(t, state);
  return (
    <span
      role="img"
      aria-label={text}
      data-tip={text}
      className="syncmark"
      data-state={state}
      data-tone={tone}
    >
      <Icon name={icon} size={12} />
    </span>
  );
}

const findFolder = (folders: Folder[], path: string): Folder | undefined => {
  for (const f of folders) {
    const found = f.path === path ? f : findFolder(f.children, path);
    if (found) return found;
  }
};

/** Библиотека в левой колонке: «Все записи», черновики, кристаллы и папки деревом с новейшими записями внутри. */
export function Library() {
  const { t, i18n } = useTranslation();
  const number = useNumber();
  // the whole registry for moving folders; the tree below shows it by crystal and author
  const tree = useQuery(q.folders());
  const allLink = useRef<HTMLAnchorElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [authorChoice, setAuthorChoice] = useLibraryAuthor();
  const author = treeAuthor(authorChoice);
  const writers = writersOf(authorChoice);
  const everything = listSearch({ crystal: null, author });
  const { crystals, id: chosen, main } = useCrystal();
  const several = crystals.length > 1;
  const shown = useQuery(q.folders({ author }));
  // Catalyst's own notes: a node of their own under the tree, unless his crystal stands in it
  const keeperTree = useQuery(q.folders({ crystal: several ? chosen : null, author }));
  const keeper = withKeeper(writers) ? (keeperTree.data?.keeper ?? 0) : 0;
  const own = several && crystals.some((c) => c.purpose === "catalyst");
  const signedOut = useAuthNeeded();
  const session = useQuery(q.session());
  const person = !!session.data?.agent.startsWith("person:");
  const canWrite = !useOff().has("write");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [menu, setMenu] = useState<{ place: MenuPlace; of: MenuOf } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [sharing, setSharing] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [moving, setMoving] = useState<Move | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const folders = useFolderMove(tree.data?.folders);
  const references = useReferenceWindow();
  const take = person && session.data?.can_write ? folders.move : undefined;
  const ask: Ask = (place, of) => setMenu({ place, of });
  const deeds: Deeds = {
    edit,
    setEdit,
    ask,
    rename: folders.rename,
    create: (parent, name) => folders.create(parent, name, several ? (main?.id ?? null) : null),
    take,
  };
  const { dropProps, isDropTarget } = useTreeDrop(area, null);
  // with one crystal, which has no row of its own, the heading takes a nested folder out to the top
  const heading = useTreeDrop(head, null, (from) => !several && !!take && fits(from.path, ""), take);
  const of = menu?.of;
  const inCrystal = of?.on === "folder" ? (of.crystal ?? main?.id) : null;
  const places = useQuery({ ...q.folders({ crystal: inCrystal }), enabled: of?.on === "folder" });

  /** A new folder is empty, so a choice of authors would hide it: the choice goes first. */
  function addFolder(path: string | null, crystal: string | null) {
    setAuthorChoice("all");
    if (path) setFolderOpen(path, true);
    setEdit({ path, crystal, mode: "child" });
  }
  // no list: the tree is drawn anew, and with it what a new folder needs to know
  useEffect(() => {
    if (!person) return;
    folderMaker.bind(() => {
      if (widthNow() === "wide" ? sidebarStore.get() : !menuStore.get()) foldColumn();
      addFolder(null, null);
    });
    return () => folderMaker.bind(null);
  });
  async function removeFolder(path: string) {
    try {
      await folderApi.remove(path);
    } catch (e) {
      failed(wordsOf(e));
    }
    for (const key of ["folders", "records"]) void qc.invalidateQueries({ queryKey: [key] });
  }
  const fold = {
    id: "collapse",
    label: t("folders.collapse"),
    keys: shortcuts.folders.menu,
    shortcut: shortcuts.folders.aria,
    run: collapseAll,
  };
  const newFolder = (path: string | null, crystal: string | null) => ({
    id: "folder",
    label: t("folders.new"),
    run: () => addFolder(path, crystal),
  });
  // the same as Ctrl and a press on the row itself
  const beside: MenuRows = [];
  if (inApp || widthNow() !== "slim") {
    beside.push(
      {
        id: "beside",
        label: t("tabs.open_beside"),
        run: () => menu && linkBeside(menu.place.el),
      },
      "-",
    );
  }
  const file = (refs: string[]) => setMoving({ records: cachedRecords(qc, refs) });
  function rowsOf(of: MenuOf): MenuRows {
    if (of.on === "library") return [...(person ? [newFolder(null, null)] : []), fold];
    if (of.on === "crystal")
      return [
        ...beside,
        {
          id: "about",
          label: t("nav.base"),
          run: () =>
            of.c.remote
              ? navigate({ to: "/crystal/$id", params: { id: of.c.id } })
              : settingsWindow.open(`storage/${crystalPage(of.c.id)}`),
        },
        // an empty folder stands in the main crystal only
        ...(person && of.c.main ? [newFolder(null, null)] : []),
      ];
    if (of.on === "records")
      return [
        ...(of.refs.length === 1 ? beside : []),
        { id: "share", label: t("tree.share"), run: () => setSharing(of.refs) },
        ...(canWrite ? [{ id: "move", label: t("folders.move_to"), run: () => file(of.refs) }] : []),
        ...(treePick.get().size
          ? ["-" as const, { id: "clear", label: t("tree.clear"), run: treePick.clear }]
          : []),
      ];
    const { f, crystal } = of;
    const at: FolderAt = { path: f.path, crystal };
    const registry = new Set(pathsOf(tree.data?.folders ?? []));
    const free = ["", ...pathsOf(places.data?.folders ?? [])].some(
      (path) => !folderReason(f.path, path, registry),
    );
    const whole = findFolder(tree.data?.folders ?? [], f.path);
    const full = !!whole && (whole.count > 0 || whole.children.length > 0);
    return [
      ...beside,
      ...(canWrite
        ? [
            {
              id: "note",
              label: t("menu.new_record"),
              run: () =>
                navigate({ to: "/new", search: { folder: f.path, crystal: crystal ?? undefined } as never }),
            },
          ]
        : []),
      ...(person
        ? [
            newFolder(f.path, crystal),
            {
              id: "rename",
              label: t("folders.rename"),
              run: () => setEdit({ path: f.path, crystal, mode: "rename" }),
            },
          ]
        : []),
      ...(take
        ? [
            {
              id: "move",
              label: t("tree.move"),
              off: !!places.data && !free,
              run: () => setMoving({ folder: at }),
            },
          ]
        : []),
      // the lists of literature are made in a person's own amemo only
      ...(session.data?.role
        ? []
        : [
            "-" as const,
            { id: "references", label: t("refs.do.list"), run: () => references.open({ folder: f.path }) },
          ]),
      ...(person
        ? [
            "-" as const,
            {
              id: "delete",
              label: t("folders.delete"),
              meta: full ? t("tree.full") : undefined,
              off: full,
              run: () => setRemoving(f.path),
            },
          ]
        : []),
    ];
  }
  const label = !of
    ? ""
    : of.on === "folder"
      ? t("folders.menu", { name: of.f.name })
      : of.on === "records"
        ? t("tree.menu", { count: of.refs.length })
        : of.on === "crystal"
          ? of.c.name
          : t("folders.root_menu");
  const who =
    writers.length === 1 ? t(`search.scope_${writers[0]}`) : t("tree.authors", { count: writers.length });
  const adding = edit?.mode === "child" && edit.path === null;
  return (
    <section className="library" aria-labelledby="library-title">
      <div
        ref={head}
        {...heading.dropProps}
        className="library__head"
        data-drop={heading.isDropTarget || undefined}
      >
        <h2 id="library-title" className="library__title">
          {t("nav.library")}
        </h2>
        {/* the choice of authors is made at the foot; while it hides some records the heading says so */}
        {writers.length > 0 && (
          <button
            type="button"
            className="library__filter"
            aria-label={t("library.clear_author", { who })}
            data-tip=""
            onClick={() => {
              setAuthorChoice("all");
              // the mark goes away: the keyboard stays in the library, on «Все записи»
              allLink.current?.focus();
            }}
          >
            <span data-name>{who}</span>
            <Icon name="close" size={12} />
          </button>
        )}
        <button
          ref={more}
          type="button"
          className="iconbtn library__more"
          aria-label={t("folders.root_menu")}
          aria-haspopup="menu"
          aria-expanded={of?.on === "library"}
          onClick={(e) => ask(atButton(e), { on: "library" })}
        >
          <Icon name="more" />
        </button>
      </div>
      <Link
        ref={allLink}
        className="library__all"
        to="/records"
        search={everything as never}
        activeOptions={{ exact: true }}
      >
        <Icon name="stack" />
        <span data-name>{t("folders.all")}</span>{" "}
        {!!shown.data?.total && (
          <span className="n">
            <Swap>{number(shown.data.total)}</Swap>
          </span>
        )}
      </Link>
      <DraftsEntry />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: правая кнопка по пустому месту — то же меню, что «⋯» у заголовка */}
      <div
        ref={area}
        {...dropProps}
        className="ftree"
        data-drop={isDropTarget || undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          if (more.current) ask({ el: more.current, byKey: false }, { on: "library" });
        }}
      >
        {/* signed out: behind the window of the sign-in no names are left to read */}
        {shown.isPending || signedOut ? (
          <GreyRows count={4} depth={0} />
        ) : several ? (
          <ul className="crystals-tree">
            {sortCrystals(crystals, i18n.language).map((c) => (
              <CrystalBranch key={c.id} c={c} current={c.id === chosen} author={author} deeds={deeds} />
            ))}
          </ul>
        ) : (
          <TreeView.Provider value={{ crystal: null, author, depth: 0 }}>
            <ul>
              {adding && <NewFolder parent="" depth={0} deeds={deeds} />}
              {shown.data?.folders.map((f) => (
                <FolderItem key={f.path} f={f} deeds={deeds} />
              ))}
            </ul>
            <TreeRecords folder="-" depth={0} ask={ask} />
          </TreeView.Provider>
        )}
        {keeper > 0 && !own && (
          <Link
            className="library__keeper"
            to="/records"
            search={{ author: "memory", ...(several && chosen ? { crystal: chosen } : {}) } as never}
          >
            <Icon name="chat" />
            <span data-name>{t("library.catalyst")}</span> <span className="n">{number(keeper)}</span>
          </Link>
        )}
      </div>
      <FrameMenu
        place={menu?.place ?? null}
        label={label}
        rows={of ? rowsOf(of) : []}
        onClose={() => setMenu(null)}
      />
      <Suspense fallback={null}>
        <Leaving>
          {(sharing || moving || removing) && (
            <TreeDialogs
              sharing={sharing}
              moving={moving}
              removing={removing}
              onRemove={removeFolder}
              onFolder={folders.move}
              onClose={() => {
                setSharing(null);
                setMoving(null);
                setRemoving(null);
              }}
            />
          )}
        </Leaving>
      </Suspense>
      {references.window}
    </section>
  );
}
