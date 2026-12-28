// The head: «catalyst», and beside it the name of the talk with all the others under it, opened, renamed and deleted
// in one place.
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { atButton, FrameMenu, type MenuPlace, type MenuRows } from "../../app/shell/FrameMenu";
import { useWidth } from "../../app/shell/width";
import { FoldPanel } from "../../ui/FoldPanel";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { enqueue, remark, UNDO_MS } from "../write/submitQueue";
import { hideTalk, SLOT, threadsKey } from "./sent";
import { dayOf } from "./when";

type Thread = components["schemas"]["ChatThread"];
type Threads = components["schemas"]["ChatThreads"];
const path = (id: string) => ({ params: { path: { slot: SLOT, thread_id: id } } }) as const;

/** The name as a field in its place: Enter and a press elsewhere keep it, Esc leaves it. */
function Rename({ name, keep, leave }: { name: string; keep: (name: string) => void; leave: () => void }) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, []);
  const end = (write: boolean) => {
    if (over.current) return;
    over.current = true;
    const next = field.current?.value.trim();
    if (write && next && next !== name) keep(next);
    leave();
  };
  return (
    <input
      ref={field}
      className="fld talk__rename"
      aria-label={t("talk.name")}
      defaultValue={name}
      maxLength={120}
      onBlur={() => end(true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        e.stopPropagation();
        end(e.key === "Enter");
      }}
    />
  );
}

/** The first row of the panel: his name, drawn as «amemo» is. It is for the eye, the reader has the name of the panel.
 * On a phone the talk is a page: one goes back from it as from every other. */
export function Top({
  name,
  children,
  onFold,
}: {
  name?: ReactNode;
  children?: ReactNode;
  onFold: () => void;
}) {
  const { t } = useTranslation();
  const page = useWidth() === "slim";
  return (
    <header className="talk__top">
      {page && <IconButton icon="back" label={t("talk.back")} onPress={onFold} />}
      <div className="talk__who">
        <span className="brand" aria-hidden="true">
          catalyst
        </span>
        {name}
      </div>
      {children}
      {!page && <FoldPanel panel="agent-chat-panel" name={t("talk.he")} onPress={onFold} />}
    </header>
  );
}

export function Head({
  scope,
  threads,
  thread,
  named,
  empty,
  open,
  onFold,
}: {
  scope: readonly unknown[];
  threads: readonly Thread[];
  thread: string | null;
  /** The button with the name: what the menu leads to gives the focus back there. */
  named: RefObject<HTMLButtonElement | null>;
  /** Nothing was asked here yet: it is the new talk. */
  empty: boolean;
  open: (thread: string | null) => void;
  onFold: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [menu, setMenu] = useState<MenuPlace | null>(null);
  const [renames, setRenames] = useState(false);
  const here = threads.find((other) => other.id === thread);
  const name = here?.title ?? t("talk.new");
  const key = threadsKey(scope);

  const rename = async (title: string) => {
    const before = here;
    if (!before) return;
    const put = (next: Thread) =>
      qc.setQueryData<Threads>(
        key,
        (old) => old && { threads: old.threads.map((other) => (other.id === next.id ? next : other)) },
      );
    put({ ...before, title });
    try {
      put(data(await api.PATCH("/chat/threads/{slot}/{thread_id}", { ...path(before.id), body: { title } })));
    } catch (e) {
      put(before);
      remark(errorText(e, t("region.offline")), true);
    }
  };
  /** It is gone from the page at once, and from the service when it cannot be taken back any more. */
  const remove = ({ id, title }: Thread) => {
    hideTalk(id, true);
    open(null);
    const back = () => {
      hideTalk(id, false);
      open(id);
    };
    enqueue({
      label: title,
      what: title,
      kind: "",
      about: [],
      body: { proposals: [], links: [] },
      toast: t("talk.deleted"),
      talk: true,
      run: async (leaving) => {
        // the page is hidden or closed: a closed one deletes nothing, and the talk is there again
        if (leaving) await new Promise((done) => setTimeout(done, UNDO_MS));
        const left = data(await api.DELETE("/chat/threads/{slot}/{thread_id}", path(id)));
        qc.setQueryData<Threads>(key, left);
        void qc.invalidateQueries({ queryKey: ["chat-agents", ...scope] });
      },
      onUndo: back,
      onIssues: (_issues, message) => {
        hideTalk(id, false);
        remark(message, true);
      },
    });
  };
  const rows: MenuRows = threads.map((other) => ({
    id: other.id,
    label: other.title,
    meta: dayOf(t, other.updated_at, i18n.language),
    current: other.id === thread,
    run: () => open(other.id),
  }));
  if (here)
    rows.push(
      "-",
      { id: "rename", label: t("talk.rename"), run: () => setRenames(true) },
      { id: "delete", label: t("talk.delete", { name: here.title }), run: () => remove(here) },
    );
  const field = renames && here && (
    <Rename
      name={here.title}
      keep={(title) => void rename(title)}
      leave={() => {
        setRenames(false);
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) named.current?.focus({ preventScroll: true });
        });
      }}
    />
  );
  // before the first question of all there is no talk to name or to choose
  const button = threads.length > 0 && (
    <h2>
      <button
        ref={named}
        type="button"
        className="talk__name"
        aria-label={t("talk.open", { name })}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => setMenu(atButton(e))}
      >
        <span>{name}</span>
        <Icon name="down" size={12} />
      </button>
    </h2>
  );
  return (
    <Top name={field || button} onFold={onFold}>
      <FrameMenu
        place={menu}
        label={t("talk.talks")}
        rows={rows}
        onClose={() => setMenu(null)}
        className="fmenu--talks"
      />
      {!empty && <IconButton icon="chatNew" label={t("talk.new")} onPress={() => open(null)} />}
    </Top>
  );
}
