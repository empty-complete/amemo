// The one panel at the right of a record (FINAL 5): three names, «История», «Источник», «Окрестность», of which only
// those stand that have something to show. How it stood is kept on this device, so the next record opens with the same
// one. «Сведения», «Похожие» and «Исходник» come over it from «⋯»: the memory does not know them.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { corner, useCorner } from "../../app/shell/corner";
import type { Room } from "./room";
import type { Attached } from "./Sources";
import "./i18n/load";

type View = components["schemas"]["RecordView"];

const NAMES = ["versions", "source", "around"] as const;
export type Name = (typeof NAMES)[number];
/** What «⋯» opens over the names. */
export type Extra = "details" | "near" | "text";
export type Paper =
  /** n: which one of the record's sources it is; none of them (-1): its place with other words of the document. */
  { is: "source"; source: View["sources"][number]; n?: number } | { is: "file"; file: Attached };

type Kept = { name: Name; open: boolean };
type State = {
  /** How the person left it. */
  kept: Kept;
  /** Folded all the same: Catalyst has the place, or there is no room beside the text of a phone. */
  off: boolean;
  /** On a phone a page of the source covers the record too. */
  over: (Extra | "source")[];
  /** The document one pressed; none: the first one. */
  paper?: Paper;
  /** The rows of the history stand, and no version is chosen: it came by memory, or one writes. */
  clean: boolean;
  /** Opened by a press: only then the left column gives its room. */
  pressed: boolean;
  /** «Что изменилось»: off it stays off until the panel is folded. */
  marks: boolean;
  /** Counts what takes the focus into the panel. */
  focus: number;
};

const KEY = "amemo.record.panel";
/** How it stood on the record one comes from: in a narrow window it goes along, and is not kept. */
let stood: Kept | null = null;
/** The page of a record is left for another kind of page. */
export const forgetPanel = () => {
  stood = null;
};

function read(): Kept {
  try {
    const { name, open } = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (NAMES.includes(name)) return { name, open: open === true };
  } catch {
    // no storage, or not ours: as at the first start
  }
  return { name: "versions", open: false };
}

function save(kept: Kept) {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // no storage: it lasts until the window closes
  }
}

function begin(room: Room, asked: boolean): State {
  const last = { over: [], marks: true, focus: 0 };
  if (asked) {
    const kept: Kept = { name: "versions", open: true };
    return { ...last, kept, off: false, clean: false, pressed: true };
  }
  const own = read();
  const kept = stood ?? { ...own, open: own.open && room === "wide" };
  const off = room === "phone" || corner.get().stands === "talk";
  return { ...last, kept, off, clean: true, pressed: false };
}

const keyOf = (p: Paper | undefined) =>
  p &&
  (p.is === "file" ? `file ${p.file.object}` : `${p.n ?? ""} ${p.source.object} ${p.source.quote ?? ""}`);

export function usePanel({
  room,
  has,
  asked,
  away,
  paper: first,
}: {
  room: Room;
  /** What has something to show; undefined: not known yet. */
  has: Record<Name, boolean | undefined>;
  /** The address names the versions, or one of them stands there. */
  asked: boolean;
  /** Two texts are joined in the place of the page. */
  away: boolean;
  /** The document that stands there when none was pressed. */
  paper: Paper | undefined;
}) {
  const { t } = useTranslation();
  const { stands } = useCorner();
  const phone = room === "phone";
  const [at, setAt] = useState(() => begin(room, asked));
  const set = (next: Partial<State>) => setAt((was) => ({ ...was, ...next }));
  const { kept, over } = at;
  // the window it was opened in: the left column that folds for it does not make a narrow one wide
  const opened = useRef({ width: window.innerWidth, wide: room === "wide" });
  const opener = useRef<Element | null>(null);

  const names = NAMES.filter((n) => (phone ? n === "versions" : true) && (has[n] ?? n === kept.name));
  const wanted = names.includes(kept.name) ? kept.name : names[0];
  const name = at.off || !kept.open ? undefined : wanted;
  const last = over.at(-1);
  /** It stands beside the text. */
  const there = !phone && !away && (!!name || !!last);

  const keep = (next: Kept) => {
    if (phone) return next;
    stood = next;
    const { width, wide } = opened.current;
    if (room === "wide" && (wide || width !== window.innerWidth)) save(next);
    return next;
  };
  const from = () => {
    const now = document.activeElement;
    // one place opened from another: the way back is that of the first one
    if (!now?.closest(".beside")) opener.current = now;
  };
  /** The focus goes back to the button in the corner when that of the panel was pressed, else to what opened it. */
  const refocus = (own: boolean) =>
    requestAnimationFrame(() => {
      const was = opener.current;
      opener.current = null;
      const now = document.activeElement;
      if (now && now !== document.body && !now.closest(".beside")) return;
      const one = (css: string) => document.querySelector<HTMLElement>(css);
      const back = was instanceof HTMLElement && was.isConnected && was !== document.body ? was : null;
      const ways = [own ? one(".leaf__panel") : null, back, name ? one(`.rec [data-opens="${name}"]`) : null];
      [...ways, one(".rec__tools [aria-haspopup]")].find((x) => x)?.focus();
    });

  const open = (next: Name, paper?: Paper) => {
    from();
    const focus = at.focus + 1;
    if (phone && next !== "versions") return set({ over: [...over, "source"], paper, focus });
    if (!name) opened.current = { width: window.innerWidth, wide: room === "wide" };
    const clean = next === "versions" ? false : at.clean;
    set({ kept: keep({ name: next, open: true }), off: false, over: [], pressed: true, paper, clean, focus });
  };
  const fold = (own = false) => {
    refocus(own);
    // nothing stood there before «Сведения»
    if (!name) return set({ over: [], pressed: false });
    const gone = { over: [], pressed: false, paper: undefined, clean: true, marks: true };
    set({ ...gone, kept: keep({ ...kept, open: false }) });
  };
  const back = () => {
    const rest = over.slice(0, -1);
    if (!rest.length && (!name || phone)) refocus(false);
    set({ over: rest, focus: at.focus + 1 });
  };
  const press = (next: Name, paper?: Paper) => {
    const same = next !== "source" || keyOf(paper) === keyOf(at.paper ?? first);
    if (name === next && !last && same) return fold();
    open(next, paper);
  };

  // an address that names a version, pressed on this very page
  const named = useRef(asked);
  useLayoutEffect(() => {
    if (asked && !named.current && (name !== "versions" || at.clean || last)) open("versions");
    named.current = asked;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, with what stood there when the page came
  useLayoutEffect(() => {
    if (asked) keep(kept);
    else if (!phone && !at.off) stood = kept;
  }, []);

  const was = useRef(room);
  useLayoutEffect(() => {
    if (was.current === room) return;
    const wasPhone = was.current === "phone";
    was.current = room;
    // on a phone only the history one has come for goes on, as a card
    if (phone) setAt((s) => (s.clean || s.kept.name !== "versions" ? { ...s, off: true } : s));
    else if (wasPhone)
      setAt((s) => {
        if (!s.over.includes("source")) return s;
        const extras = s.over.filter((x) => x !== "source");
        return { ...s, kept: { name: "source", open: true }, off: false, over: extras };
      });
  }, [room, phone]);

  // one place for two panels: Catalyst has come, this one folds, and is not forgotten
  const seen = useRef(stands);
  useLayoutEffect(() => {
    if (seen.current === stands) return;
    seen.current = stands;
    if (stands === "talk") setAt((s) => ({ ...s, off: true, over: [] }));
  }, [stands]);
  useLayoutEffect(() => {
    if (!there) return;
    corner.stand("page");
    return () => corner.leave("page");
  }, [there]);
  const now = useRef(open);
  now.current = open;
  const offered = there || away || phone ? undefined : names.filter((n) => has[n]);
  const next = offered?.includes(kept.name) ? kept.name : offered?.[0];
  useLayoutEffect(() => {
    if (!next) return;
    corner.offer({ name: t(`page.panel.${next}`), open: () => now.current(next) });
    return () => corner.offer(null);
  }, [next, t]);

  return {
    /** The names it offers, and the one that stands there; none: it is folded. */
    names,
    name,
    /** What covers it. */
    over: last,
    there,
    paper: at.paper ?? first,
    clean: at.clean,
    gives: at.pressed,
    marks: at.marks,
    focus: at.focus,
    /** From the page or by a key: the same press folds it. */
    press,
    /** By its own names. */
    show: (next: Name) => {
      if (next === name && !last) return;
      const clean = next === "versions" ? false : at.clean;
      // the focus stays on the name
      set({ kept: keep({ name: next, open: true }), over: [], clean, focus: 0 });
    },
    extra: (what: Extra) => {
      from();
      set({ over: [...over.filter((x) => x !== what), what], pressed: true, focus: at.focus + 1 });
    },
    back: over.length > 1 || (last && name) || phone ? back : undefined,
    fold,
    setMarks: (marks: boolean) => set({ marks }),
    /** A version is chosen: the document of the one before is not its own. */
    step: () => set({ clean: false, paper: undefined }),
    /** The writing begins: the rows stay, with no version chosen; the card of a phone closes. */
    rest: () => setAt((s) => ({ ...s, clean: true, off: s.off || phone, over: phone ? [] : s.over })),
  };
}
export type Panel = ReturnType<typeof usePanel>;
