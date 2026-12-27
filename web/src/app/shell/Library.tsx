import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { type DropItem, type TextDropItem, useDrag, useDrop } from "react-aria";
import { Dialog, Heading, Menu, MenuItem, Popover, Separator } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, problemText as apiProblemText } from "../../api/errors";
import { folderApi } from "../../api/folders";
import { q, type TreeAuthor } from "../../api/queries";
import type { components } from "../../api/schema";
import { ExportForm } from "../../features/bundles/ExportForm";
import { type Crystal, rememberCrystal, useCrystal } from "../../features/crystals/choice";
import { DraftsEntry } from "../../features/drafts/DraftsEntry";
import { recordPath } from "../../features/records/RecordList";
import { useReferenceWindow } from "../../features/references/open";
import { type LinkState, LOOK, linkState } from "../../features/team/state";
import { stateText } from "../../features/team/words";
import { MoveDialog } from "../../features/write/MoveDialog";
import { useMoveRecord, useMoveRecords } from "../../features/write/move";
import { Icon } from "../../ui/icons";
import { useHeld } from "../../ui/motion/useHeld";
import { Window } from "../../ui/Window";
import { useFolderMove } from "./FolderMove";
import {
  collapseAll,
  setFolderOpen,
  treeAuthor,
  treePick,
  useLibraryAuthor,
  useOpen,
  useTreePick,
} from "./folderTree";

type Folder = components["schemas"]["Folder"];

/** What the tree below shows: one crystal's records (null — every crystal) and whose records (the author choice;
 * «Все» and «Каталист» leave out Catalyst's own notes: they have a node of their own). */
type TreeViewState = { crystal: string | null; author: TreeAuthor };
const TreeView = createContext<TreeViewState>({ crystal: null, author: "library" });
/** The address of a folder's or a crystal's list from the tree. */
const listSearch = (view: TreeViewState, folder?: string) => ({
  ...(folder ? { folder } : {}),
  ...(view.crystal ? { crystal: view.crystal } : {}),
  ...(view.author !== "library" ? { author: view.author } : {}),
});
export const RECORD_MIME = "application/x-amemo-ref";
const FOLDER_MIME = "application/x-amemo-folder";
type DropFolder = (from: string, parent: string | null) => Promise<void>;

/** Имя папки на месте: Enter — готово, Esc — отмена; ошибки службы словами под полем. */
function NameInput({
  initial,
  label,
  onDone,
  onCancel,
}: {
  initial: string;
  label: string;
  onDone: (v: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const onKey = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const name = v.trim();
    if (!name) return onCancel();
    setErr(await onDone(name));
  };
  return (
    <span className="fname">
      <input
        className="fld"
        // biome-ignore lint/a11y/noAutofocus: поле появилось по нажатию «+ Папка» или «Переименовать»
        autoFocus
        aria-label={label}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onContextMenu={(e) => e.stopPropagation()}
        onKeyDown={onKey}
        onBlur={() => !v.trim() && onCancel()}
      />
      {err && (
        <span className="fielderr" role="alert">
          {err}
        </span>
      )}
    </span>
  );
}

const problemText = (e: unknown) => (e instanceof ApiError ? apiProblemText(e) : String(e));

type Summary = components["schemas"]["RecordSummary"];

/** Ссылки заметок дерева сверху вниз — для Shift-диапазона. */
const treeOrder = () =>
  [...document.querySelectorAll<HTMLElement>(".library [data-ref]")].map((el) => el.dataset.ref ?? "");

/** Точка меню: у правого щелчка — курсор, у клавиши меню (Shift+F10) — под строкой. */
const pointOf = (e: MouseEvent) => {
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: r.left + 16, y: r.bottom };
};

type Point = { x: number; y: number };
/** Что открыто правой кнопкой: пустое место панели, папка (crystal — чья ветка) или выбранные заметки. */
type MenuAt =
  | { at: Point; on: "root" }
  | { at: Point; on: "folder"; f: Folder; crystal: string | null }
  | { at: Point; on: "records" };
/** Что правится на месте: имя папки или новая папка внутри (path null — в корне). */
type Edit = { path: string | null; mode: "rename" | "child" };

/** Меню в точке правого щелчка, как в Obsidian: опора — невидимая точка, пункты — React Aria Menu. */
function PointMenu({
  at,
  label,
  items,
  onAction,
  onClose,
}: {
  at: Point | null;
  label: string;
  items: ({ id: string; label: string; meta?: ReactNode } | "-")[];
  onAction: (key: string) => void;
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const { point, name, entries } = useHeld({ point: at, name: label, entries: items }, !!at);
  return (
    <>
      <span
        ref={anchorRef}
        aria-hidden="true"
        className="ctx__anchor"
        style={{ left: point?.x, top: point?.y }}
      />
      <Popover
        triggerRef={anchorRef}
        isOpen={!!at}
        onOpenChange={(o) => !o && onClose()}
        placement="bottom start"
        offset={4}
        className="palette ctxmenu"
      >
        <Menu
          aria-label={name}
          autoFocus="first"
          className="palette__list"
          onAction={(k) => {
            onClose();
            onAction(String(k));
          }}
        >
          {entries.map((it, i) =>
            it === "-" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: разделители без своих ключей, порядок не меняется
              <Separator key={`sep${i}`} className="ctxmenu__sep" />
            ) : (
              <MenuItem key={it.id} id={it.id} textValue={it.label} className="palette__opt ctxmenu__opt">
                <span className="palette__label">{it.label}</span>
                {it.meta != null && <span className="palette__meta">{it.meta}</span>}
              </MenuItem>
            ),
          )}
        </Menu>
      </Popover>
    </>
  );
}

/** Перенос в папку или корень: целая ветка, одна запись или выбранные записи. */
function useTreeDrop(
  ref: RefObject<HTMLElement | null>,
  to: string | null,
  name: string,
  dropFolder?: DropFolder,
) {
  const { t } = useTranslation();
  const move = useMoveRecord();
  const moveMany = useMoveRecords();
  return useDrop({
    ref,
    getDropOperation: (types) =>
      types.has(RECORD_MIME) || (dropFolder && types.has(FOLDER_MIME)) ? "move" : "cancel",
    async onDrop(e) {
      const folder = e.items.find(
        (it): it is TextDropItem => it.kind === "text" && it.types.has(FOLDER_MIME),
      );
      if (folder) {
        await dropFolder?.(await folder.getText(FOLDER_MIME), to);
        return;
      }
      const refs = await Promise.all(
        (e.items as DropItem[])
          .filter((it): it is TextDropItem => it.kind === "text" && it.types.has(RECORD_MIME))
          .map((it) => it.getText(RECORD_MIME)),
      );
      const [one] = refs;
      if (refs.length === 1 && one) move(one, to, t("folders.moved", { to: name }));
      else if (refs.length > 1) {
        moveMany(refs, to, t("folders.moved_many", { count: refs.length, to: name }));
        treePick.clear();
      }
    },
  });
}

/** Запись в дереве: щелчок открывает её в рабочей области и выбирает; Ctrl/⌘ — добавить к выбору, Shift —
 * диапазон, правая кнопка — меню выбранного; строку (или все выбранные) можно перетащить на другую папку. */
function TreeRecord({
  r,
  current,
  picked,
  onMenu,
}: {
  r: Summary;
  current: boolean;
  picked: boolean;
  onMenu: (m: MenuAt) => void;
}) {
  const path = useRouterState({ select: (st) => st.location.pathname });
  const { dragProps, isDragging } = useDrag({
    getItems: () => {
      const sel = treePick.get();
      const refs = sel.has(r.ref) ? [...sel] : [r.ref];
      return refs.map((ref) => ({ [RECORD_MIME]: ref, "text/plain": ref === r.ref ? r.label : ref }));
    },
    // щелчок и клавиши по строке — открыть запись, а не начать перетаскивание с клавиатуры (иначе следующий
    // щелчок отменяет перетаскивание); мышью строку тянут как раньше, с клавиатуры — «Перенести в папку»
    hasDragButton: true,
  });
  return (
    <li
      {...dragProps}
      data-dragging={isDragging || undefined}
      data-ref={r.ref}
      data-picked={picked || undefined}
    >
      <Link
        className="frec"
        {...recordPath(r.ref)}
        aria-current={current ? "page" : undefined}
        title={r.label}
        onClick={(e) => {
          const add = e.ctrlKey || e.metaKey;
          if (e.shiftKey) {
            e.preventDefault();
            treePick.range(r.ref, treeOrder(), { add, from: path.split("/").pop() ?? null });
          } else if (add) {
            e.preventDefault();
            treePick.toggle(r.ref);
          } else treePick.set([r.ref]);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!treePick.get().has(r.ref)) treePick.set([r.ref]);
          onMenu({ at: pointOf(e), on: "records" });
        }}
      >
        <Icon name="file" size={14} />
        <span>{r.label}</span>
      </Link>
    </li>
  );
}

/** Записи раздела (без вложенных папок — они стоят своими ветками): грузятся при раскрытии, все страницы подряд —
 * «Показать ещё» в дереве нет. folder «-» — записи без папки, они стоят в корне под папками. */
function TreeRecords({ folder, onMenu }: { folder: string; onMenu: (m: MenuAt) => void }) {
  const { t } = useTranslation();
  const view = useContext(TreeView);
  const list = useInfiniteQuery(
    q.recordPages(folder, { crystal: view.crystal ?? undefined, author: view.author }, folder === "-"),
  );
  const path = useRouterState({ select: (st) => st.location.pathname });
  const picked = useTreePick();
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const root = folder === "-";
  if (list.isPending) return root ? null : <p className="frecs__note">{t("region.loading")}</p>;
  if (!items.length) return null;
  return (
    <ul className={root ? "frecs frecs--root" : "frecs"}>
      {items.map((r) => (
        <TreeRecord
          key={r.ref}
          r={r}
          current={path.endsWith(`/${r.ref}`)}
          picked={picked.has(r.ref)}
          onMenu={onMenu}
        />
      ))}
      {isFetchingNextPage && <li className="frecs__note">{t("records.loading_more")}</li>}
    </ul>
  );
}

/** Окна для выбранных заметок: поделиться (подборка с исходными файлами) и перенести в папку. */
function TreeDialogs({
  sharing,
  moving,
  onClose,
}: {
  sharing: string[] | null;
  moving: string[] | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const moveMany = useMoveRecords();
  return (
    <>
      <Window
        isOpen={sharing != null}
        onOpenChange={(o) => !o && onClose()}
        isDismissable
        className="modal modal--wide"
      >
        <Dialog className="modal__in" aria-label={t("tree.share_title")}>
          <Heading slot="title">{t("tree.share_title")}</Heading>
          <p className="muted">{t("tree.share_hint")}</p>
          {sharing && <ExportForm refs={sharing} share />}
        </Dialog>
      </Window>
      <MoveDialog
        current={null}
        open={moving != null}
        onClose={onClose}
        onMove={(to, name) => {
          if (moving) moveMany(moving, to, t("folders.moved_many", { count: moving.length, to: name }));
          treePick.clear();
        }}
      />
    </>
  );
}

function FolderItem({
  f,
  edit,
  setEdit,
  error,
  onMenu,
  dropFolder,
  renameFolder,
}: {
  f: Folder;
  edit: Edit | null;
  setEdit: (e: Edit | null) => void;
  error: { path: string; text: string } | null;
  onMenu: (m: MenuAt) => void;
  dropFolder?: DropFolder;
  renameFolder: (from: string, to: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const view = useContext(TreeView);
  const [open, toggle] = useOpen(f.path);
  const ref = useRef<HTMLLIElement>(null);
  const { dropProps, isDropTarget } = useTreeDrop(ref, f.path, f.name, dropFolder);
  const { dragProps } = useDrag({
    isDisabled: !dropFolder,
    hasDragButton: true,
    getItems: () => [{ [FOLDER_MIME]: f.path }],
    getAllowedDropOperations: () => ["move"],
  });
  const mode = edit?.path === f.path ? edit.mode : "idle";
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
  const menuProps = {
    "aria-keyshortcuts": "Shift+F10",
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      onMenu({ at: { x: rect.left + 16, y: rect.bottom }, on: "folder", f, crystal: view.crystal });
    },
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      onMenu({ at: pointOf(e), on: "folder", f, crystal: view.crystal });
    },
  };
  return (
    <li ref={ref} {...dropProps} data-drop={isDropTarget || undefined}>
      {mode === "rename" ? (
        <NameInput
          initial={f.name}
          label={t("folders.rename")}
          onCancel={() => setEdit(null)}
          onDone={async (name) => {
            const to = f.path.includes("/") ? `${f.path.slice(0, f.path.lastIndexOf("/"))}/${name}` : name;
            try {
              await renameFolder(f.path, to);
              setEdit(null);
              return null;
            } catch (e) {
              return problemText(e);
            }
          }}
        />
      ) : (
        <div className="folder-row">
          {expandable ? (
            <button
              {...menuProps}
              type="button"
              className="frow-btn ftoggle"
              aria-label={t(shown ? "folders.collapse_folder" : "folders.expand_folder", { name: f.name })}
              aria-expanded={shown}
              onClick={toggle}
            >
              <Icon name="chev" size={12} className="ftoggle__chev" />
            </button>
          ) : (
            // the chevron's place stays: names keep one alignment
            <span className="ftoggle" aria-hidden="true" />
          )}
          <Link
            {...dragProps}
            {...menuProps}
            to="/records"
            search={listSearch(view, f.path) as never}
            data-folder-path={f.path}
            title={t("records.count", { count: f.count })}
          >
            <Icon name="folder" />
            <span title={f.name}>{f.name}</span> <span className="n">{f.count}</span>
          </Link>
        </div>
      )}
      {error?.path === f.path && (
        <span className="fielderr" role="alert">
          {error.text}
        </span>
      )}
      {((shown && f.children.length > 0) || mode === "child") && (
        <ul>
          {(shown ? f.children : []).map((c) => (
            <FolderItem
              key={c.path}
              f={c}
              edit={edit}
              setEdit={setEdit}
              error={error}
              onMenu={onMenu}
              dropFolder={dropFolder}
              renameFolder={renameFolder}
            />
          ))}
          {mode === "child" && (
            <li>
              <NewFolder parent={f.path} onClose={() => setEdit(null)} />
            </li>
          )}
        </ul>
      )}
      {shown && own > 0 && <TreeRecords folder={f.path} onMenu={onMenu} />}
    </li>
  );
}

function NewFolder({
  parent,
  onClose,
  reveal,
}: {
  parent: string | null;
  onClose: () => void;
  reveal?: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return (
    <NameInput
      initial=""
      label={t("folders.new_name")}
      onCancel={onClose}
      onDone={async (name) => {
        try {
          await folderApi.create(parent ? `${parent}/${name}` : name);
          if (reveal) setFolderOpen(`crystal:${reveal}`, true);
          qc.invalidateQueries({ queryKey: ["folders"] });
          onClose();
          return null;
        } catch (e) {
          return problemText(e);
        }
      }}
    />
  );
}

/** A crystal at the top of the tree when there are several: its folders and its records without a folder inside.
 * Its name opens its records and makes it the chosen crystal (the switcher on the screens is the same state); a team
 * crystal carries the state of its exchange when the service gives one. */
function CrystalBranch({
  c,
  current,
  author,
  folder,
  onMenu,
}: {
  c: Crystal;
  current: boolean;
  author: TreeAuthor;
  folder: (f: Folder) => ReactNode;
  onMenu: (m: MenuAt) => void;
}) {
  const { t } = useTranslation();
  const [open, toggle] = useOpen(`crystal:${c.id}`);
  const tree = useQuery(q.folders({ crystal: c.id, author }));
  const view = { crystal: c.id, author };
  const expandable = !!tree.data && (tree.data.folders.length > 0 || tree.data.unfiled > 0);
  const shown = open && expandable;
  const state = c.remote ? linkState(c.remote) : null;
  return (
    <li className="crystal-branch">
      <div className="folder-row">
        {expandable ? (
          <button
            type="button"
            className="frow-btn ftoggle"
            aria-label={t(shown ? "folders.collapse_folder" : "folders.expand_folder", { name: c.name })}
            aria-expanded={shown}
            onClick={toggle}
          >
            <Icon name="chev" size={12} className="ftoggle__chev" />
          </button>
        ) : (
          <span className="ftoggle" aria-hidden="true" />
        )}
        <Link
          to="/records"
          search={listSearch(view) as never}
          aria-current={current ? "true" : undefined}
          title={t("records.count", { count: tree.data?.total ?? c.atoms })}
          onClick={(e) => {
            // opened beside, it is only an address
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) rememberCrystal(c.id);
          }}
        >
          <Icon name="crystal" />
          <span title={c.name}>{c.name}</span>
          {state && (
            <>
              {" "}
              <SyncMark state={state} />
            </>
          )}{" "}
          <span className="n">{tree.data?.total ?? ""}</span>
        </Link>
      </div>
      {shown && tree.data && (
        <TreeView.Provider value={view}>
          {tree.data.folders.length > 0 && <ul>{tree.data.folders.map(folder)}</ul>}
          <TreeRecords folder="-" onMenu={onMenu} />
        </TreeView.Provider>
      )}
    </li>
  );
}

/** The exchange state of a team crystal, the same icon and sentence as the switcher and the settings (linkState):
 * a check only when everything is sent. It stands after the name, so a long cut name never hides it; it sits inside
 * the crystal's link, so its words join the link's accessible name and show as its tooltip. */
function SyncMark({ state }: { state: LinkState }) {
  const { t } = useTranslation();
  const [icon, tone] = LOOK[state];
  const text = stateText(t, state);
  return (
    <span role="img" aria-label={text} title={text} className="syncmark" data-state={state} data-tone={tone}>
      <Icon name={icon} size={12} />
    </span>
  );
}

/** Библиотека в левой колонке: «Все записи», папки деревом с записями внутри, записи без папки в корне. */
export function Library() {
  const { t } = useTranslation();
  // the whole registry for moving folders; the tree below shows it by crystal and author
  const tree = useQuery(q.folders());
  const allLink = useRef<HTMLAnchorElement>(null);
  const [authorChoice, setAuthorChoice] = useLibraryAuthor();
  const author = treeAuthor(authorChoice);
  const everything = listSearch({ crystal: null, author });
  const { crystals, id: chosen, main } = useCrystal();
  const several = crystals.length > 1;
  const shown = useQuery(q.folders({ author }));
  // Catalyst's own notes: a node of their own under the tree, in the chosen crystal
  const keeperTree = useQuery(q.folders({ crystal: several ? chosen : null, author }));
  const keeper = authorChoice === "all" || authorChoice === "keeper" ? (keeperTree.data?.keeper ?? 0) : 0;
  const session = useQuery(q.session());
  const person = !!session.data?.agent.startsWith("person:");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState<{ path: string; text: string } | null>(null);
  const [sharing, setSharing] = useState<string[] | null>(null);
  const [moving, setMoving] = useState<string[] | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const folderMove = useFolderMove(tree.data?.folders);
  const references = useReferenceWindow();
  const dropFolder = person && session.data?.can_write ? folderMove.drop : undefined;
  const { dropProps, isDropTarget } = useTreeDrop(area, null, t("folders.unfiled"), dropFolder);
  const count = useTreePick().size;
  const items = (() => {
    if (!menu) return [];
    if (menu.on === "records")
      return [
        { id: "share", label: t("tree.share"), meta: count },
        { id: "move", label: t("tree.move") },
        "-" as const,
        { id: "clear", label: t("tree.clear") },
      ];
    if (menu.on === "folder")
      return [
        { id: "note", label: t("folders.new_note") },
        ...(person ? [{ id: "child", label: t("folders.new_inside") }] : []),
        { id: "list", label: t("folders.open_list") },
        { id: "references", label: t("refs.do.list") },
        ...(person ? ["-" as const, { id: "rename", label: t("folders.rename") }] : []),
        ...(dropFolder ? [{ id: "move_folder", label: t("folders.move_action") }] : []),
        ...(person ? [{ id: "delete", label: t("folders.delete") }] : []),
      ];
    return [
      { id: "note", label: t("folders.new_note") },
      ...(person ? [{ id: "child", label: t("folders.new") }] : []),
      "-" as const,
      { id: "all", label: t("folders.all_list") },
      { id: "import", label: t("tree.import") },
      { id: "collapse", label: t("folders.collapse"), meta: "⇧C" },
    ];
  })();
  const onAction = async (k: string) => {
    if (!menu) return;
    const f = menu.on === "folder" ? menu.f : null;
    const crystal = menu.on === "folder" ? menu.crystal : null;
    setError(null);
    if (menu.on === "records") {
      const refs = [...treePick.get()];
      if (k === "share") setSharing(refs);
      if (k === "move") setMoving(refs);
      if (k === "clear") treePick.clear();
      return;
    }
    if (k === "note")
      navigate({ to: "/new", search: { folder: f?.path ?? "-", ...(crystal ? { crystal } : {}) } as never });
    if (k === "child") {
      if (f) setFolderOpen(f.path, true);
      setEdit({ path: f?.path ?? null, mode: "child" });
    }
    if (k === "rename" && f) setEdit({ path: f.path, mode: "rename" });
    if (k === "move_folder" && f && dropFolder) folderMove.choose(f.path);
    if (k === "list") navigate({ to: "/records", search: listSearch({ crystal, author }, f?.path) as never });
    if (k === "references" && f) references.open({ folder: f.path });
    if (k === "all") navigate({ to: "/records", search: everything as never });
    if (k === "import") navigate({ to: "/bundles", search: { tab: "import" } as never });
    if (k === "collapse") collapseAll();
    if (k === "delete" && f) {
      try {
        await folderApi.remove(f.path);
        for (const key of ["folders", "records"]) qc.invalidateQueries({ queryKey: [key] });
      } catch (e) {
        setError({ path: f.path, text: problemText(e) });
      }
    }
  };
  const label =
    menu?.on === "folder"
      ? t("folders.menu", { name: menu.f.name })
      : menu?.on === "records"
        ? t("tree.menu", { count })
        : t("folders.root_menu");
  return (
    <section className="library" aria-labelledby="library-title">
      <div className="library__head">
        <h2 id="library-title" className="library__title">
          {t("nav.library")}
        </h2>
        {/* the author filter lives in the panel's foot; while it hides some records the heading says so */}
        {authorChoice !== "all" && (
          <button
            type="button"
            className="library__filter"
            aria-label={t("library.clear_author", { who: t(`search.scope_${authorChoice}`) })}
            title={t("library.clear_author", { who: t(`search.scope_${authorChoice}`) })}
            onClick={() => {
              setAuthorChoice("all");
              // the mark goes away: the keyboard stays in the library, on «Все записи»
              allLink.current?.focus();
            }}
          >
            <span>{t(`search.scope_${authorChoice}`)}</span>
            <Icon name="cross" size={12} />
          </button>
        )}
      </div>
      <Link
        ref={allLink}
        className="library__all"
        to="/records"
        search={everything as never}
        activeOptions={{ exact: true }}
      >
        <Icon name="stack" />
        <span>{t("folders.all")}</span>
      </Link>
      <DraftsEntry />
      {/* дерево, как в Obsidian: папки, под ними — записи без папки; правая кнопка по пустому месту — новая
          заметка, папка, импорт; перетаскивание сюда — в корень */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: правая кнопка по пустому месту — сокращение мышью; с клавиатуры то же — клавишей меню (Shift+F10) */}
      <div
        ref={area}
        {...dropProps}
        className="ftree"
        data-drop={isDropTarget || undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ at: pointOf(e), on: "root" });
        }}
      >
        {dropFolder && <span className="ftree__root">{t("folders.root")}</span>}
        {several ? (
          <ul className="crystals-tree">
            {crystals.map((c) => (
              <CrystalBranch
                key={c.id}
                c={c}
                current={c.id === chosen}
                author={author}
                folder={(f) => (
                  <FolderItem
                    key={f.path}
                    f={f}
                    edit={edit}
                    setEdit={setEdit}
                    error={error}
                    onMenu={setMenu}
                    dropFolder={dropFolder}
                    renameFolder={folderMove.rename}
                  />
                )}
                onMenu={setMenu}
              />
            ))}
            {edit?.mode === "child" && edit.path === null && (
              <li>
                <NewFolder parent={null} reveal={main?.id} onClose={() => setEdit(null)} />
              </li>
            )}
          </ul>
        ) : (
          <TreeView.Provider value={{ crystal: null, author }}>
            <ul>
              {shown.data?.folders.map((f) => (
                <FolderItem
                  key={f.path}
                  f={f}
                  edit={edit}
                  setEdit={setEdit}
                  error={error}
                  onMenu={setMenu}
                  dropFolder={dropFolder}
                  renameFolder={folderMove.rename}
                />
              ))}
              {edit?.mode === "child" && edit.path === null && (
                <li>
                  <NewFolder parent={null} onClose={() => setEdit(null)} />
                </li>
              )}
            </ul>
            <TreeRecords folder="-" onMenu={setMenu} />
          </TreeView.Provider>
        )}
        {keeper > 0 && (
          <Link
            className="library__keeper"
            to="/records"
            search={{ author: "memory", ...(several && chosen ? { crystal: chosen } : {}) } as never}
            title={t("records.count", { count: keeper })}
          >
            <Icon name="chat" />
            <span>{t("library.catalyst")}</span> <span className="n">{keeper}</span>
          </Link>
        )}
      </div>
      <PointMenu
        at={menu?.at ?? null}
        label={label}
        items={items}
        onAction={onAction}
        onClose={() => setMenu(null)}
      />
      <TreeDialogs
        sharing={sharing}
        moving={moving}
        onClose={() => {
          setSharing(null);
          setMoving(null);
        }}
      />
      {folderMove.dialog}
      {references.window}
    </section>
  );
}
