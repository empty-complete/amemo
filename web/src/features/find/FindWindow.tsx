// The search window: one field, sections, filters and rows that lead somewhere. Its rows are made in answer.ts and
// filters.ts; here is what the keys and the pointer do with them.
import { Button } from "@heroui/react";
import { useRouter } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { inApp } from "../../app/shell/WindowControls";
import { SelectionPill } from "../../ui/amorph/SelectionPill";
import { FilterChip } from "../../ui/FilterPill";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useStays } from "../../ui/Leaving";
import { watchChips } from "../../ui/motion/chips";
import { Window } from "../../ui/Window";
import { keeperOf, useConnections } from "../chat/api";
import { launchWords, ownerKey } from "../chat/context";
import { useNeeds } from "../settings/needs";
import { useActions } from "./actions";
import { type Answer, MANY, MOST, SECTIONS, type Section, useAnswer } from "./answer";
import { useAuthors } from "./authors";
import {
  authorsOf,
  type Chip,
  chipId,
  type FilterOf,
  own,
  toRecords,
  toSearch,
  withAuthors,
  withChip,
  without,
} from "./chips";
import { filterGroups } from "./filters";
import { beside, type Page, reach } from "./go";
import { useOptions } from "./options";
import { Foot, Line, useEnds } from "./parts";
import { usePeople } from "./people";
import type { Row } from "./rows";
import { signOf, withoutSign } from "./signs";
import { type Asked, findWindow, LETTERS } from "./store";
import "./find.css";

export { Seeing } from "./Seeing";

const TOLD_MS = 600;
const LIST = "find-list";
const ROW = "find-row-";
/** Widths of the grey rows, in rem. */
const GREY = [13, 19, 11, 16, 21];
const ACROSS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };
const ME: Chip = { of: "author", value: "mine" };
const markOf = (row: Row) => (row.icon === "catalyst" ? undefined : row.icon);

/** What the reader hears, and what stands there when nothing was found. */
const told = (answer: Answer, t: TFunction) => {
  if (answer.fail === "offline") return t("find.offline");
  if (answer.fail) return t(answer.again ? "find.again" : "region.search");
  return answer.say ?? t("find.found", { n: answer.count });
};
/** The next section, after the last the first one. */
const beyond = (all: readonly Section[], now: Section, by: number) =>
  all.at((all.indexOf(now) + by) % all.length) ?? "all";

/** The button «Найти» that is on the screen now, wherever it stands; without one the window opens from its middle. */
const finder = () =>
  [...document.querySelectorAll('[aria-keyshortcuts~="Control+K"]')].find(
    (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden",
  ) ?? null;

export default function FindWindow({ asked }: { asked: Asked }) {
  const { t } = useTranslation();
  const stays = useStays();
  const [by] = useState(finder);
  // after the effect of the window that gives the focus back: what was chosen may take it further
  useEffect(() => {
    if (!stays) findWindow.left(asked.turn);
  }, [stays, asked.turn]);
  useEffect(() => () => findWindow.left(asked.turn), [asked.turn]);
  return (
    <Window
      by={by}
      className="modal fwin"
      isKeyboardDismissDisabled
      onOpenChange={(open) => !open && findWindow.close()}
    >
      <Dialog className="fwin__in" aria-label={t("find.window")}>
        <Inside asked={asked} />
      </Dialog>
    </Window>
  );
}

function Inside({ asked }: { asked: Asked }) {
  const { t } = useTranslation();
  const router = useRouter();
  const { tab } = asked;
  const input = useRef<HTMLInputElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const set = useRef<HTMLSpanElement>(null);
  const ghosts = useRef<HTMLSpanElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const [text, setText] = useState(asked.text);
  const [caret, setCaret] = useState(asked.text.length);
  /** The place of a sign that Esc has made a letter like any other. */
  const [plain, setPlain] = useState<number | null>(null);
  /** «Фильтры» by a press: the words step aside, and the field looks through the filters. */
  const [filter, setFilter] = useState<{ aside: string; of: FilterOf | null } | null>(null);
  const [mine, setMine] = useState(() => own(asked.chips));
  const [authors, setAuthors] = useAuthors();
  const [still, setStill] = useState(!mine.length);
  const [section, setSection] = useState<Section>("all");
  const [many, setMany] = useState(MANY);
  /** The row the person has moved to; before that the first one is chosen. */
  const [moved, setMoved] = useState<string | null>(null);
  const [said, setSaid] = useState("");

  const chips = useMemo(() => withAuthors(mine, authors), [mine, authors]);
  const sign = filter ? null : signOf(text, caret, plain);
  const choosing = !!filter || !!sign;
  /** What is looked for: without the sign and its word, and without the letters that look for a filter. */
  const words = filter ? filter.aside : sign ? withoutSign(text, sign) : text;

  const { met } = useNeeds();
  const people = usePeople(!tab);
  const sections = SECTIONS.filter((id) => {
    if (id === "all" || id === "records") return true;
    if (id === "documents")
      return (
        met.has("owner") && met.has("home") && met.has("documents") && !mine.some((c) => c.of === "kind")
      );
    return !mine.length && (id === "actions" || !!people?.length);
  });
  const sec = sections.includes(section) ? section : "all";

  const { query, session } = useConnections();
  const owner = ownerKey(session.data?.base, session.data?.agent);
  const ask = useCallback((q: string) => launchWords(owner, q), [owner]);
  const open = useCallback(() => ask(""), [ask]);
  const keeper = !tab && met.has("catalyst") && !!keeperOf(query.data);
  const actions = useActions(keeper ? open : null);
  const answer = useAnswer(
    { text: words, sec, chips, still, many, tab, people },
    actions,
    keeper ? ask : null,
  );
  const { options, nameOf } = useOptions(choosing, chips);
  const of = filter ? filter.of : sign?.sign === "@" ? "author" : sign?.sign === "#" ? "tag" : null;
  const letters = filter ? text.trim().replace(/^[/@#]/, "") : (sign?.word ?? "");
  const waiting = !choosing && answer.waiting;
  const groups = choosing ? filterGroups(options, chips, of, letters, t) : waiting ? [] : answer.groups;

  const rows = groups.flatMap((g) => g.rows);
  const free = rows.filter((x) => !x.off);
  // the choice follows the thing the person has moved to; else it is the first row, and none under a failure
  const kept = moved === null ? undefined : free.find((x) => x.id === moved);
  const chosen = kept ?? (answer.fail && !choosing ? undefined : free[0]);
  const note = choosing ? !rows.length && t("find.nothing") : !waiting && answer.say;
  /** The first rows are just there; after that the filters and the rows take turns softly. */
  const chose = useRef(false);
  if (choosing) chose.current = true;
  /** Under another question the list is read from its beginning. */
  const question = choosing ? `${of} ${letters}` : answer.question;

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the window comes
  useLayoutEffect(() => {
    const before = findWindow.arrived(asked.turn);
    input.current?.focus({ preventScroll: true });
    if (before === null) input.current?.select();
    else type(before, before.length);
  }, []);
  useEffect(() => {
    if (!line.current || !set.current || !ghosts.current) return;
    return watchChips(line.current, set.current, ghosts.current, { fold: () => false, width: () => {} });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new chip may take a line of its own: the words stay seen
  useLayoutEffect(() => {
    if (line.current) line.current.scrollTop = line.current.scrollHeight;
  }, [chips.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the question changes
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [question]);
  // a chosen section stands in sight and takes the focus along
  useLayoutEffect(() => {
    const now = tabs.current?.querySelector<HTMLElement>(`[data-sec="${sec}"]`);
    if (tabs.current?.contains(document.activeElement)) now?.focus();
    now?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [sec]);
  useEnds(list, false);
  useEnds(tabs, true);

  // the reader hears the answer when the letters rest
  const news = choosing || answer.behind || answer.fail || !words.trim() ? "" : told(answer, t);
  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(() => setSaid(news), TOLD_MS);
    return () => clearTimeout(timer);
  }, [news]);

  /** A key that came before the answer: it is meant for the rows of this question, not for those still there. */
  const early = useRef<"open" | "beside" | "next" | null>(null);
  useEffect(() => {
    const key = early.current;
    if (!key || answer.behind) return;
    early.current = null;
    if (choosing) return;
    if (key === "next") step(1);
    else pick(chosen, key === "beside");
  });

  function setWords(next: string, at = next.length) {
    early.current = null;
    setText(next);
    setCaret(at);
    setMoved(null);
    setMany(MANY);
  }
  function type(value: string, at: number) {
    // «!» before the words: my own records
    const me = !filter && /^!(?=\S|$)/.test(value);
    const next = me ? value.slice(1) : value;
    if (plain !== null && !/[/@#]/.test(next[plain] ?? "")) setPlain(null);
    setWords(next, me ? at - 1 : at);
    if (me) put(withChip(chips, ME), "find.added", nameOf(ME));
  }
  /** says: what the reader hears about the change. */
  function put(next: Chip[], says: "find.added" | "find.removed" | "find.cleared", name = "") {
    const who = authorsOf(next);
    setMine(own(next));
    if (who.join() !== authors.join()) setAuthors(who);
    setStill(false);
    setMoved(null);
    setMany(MANY);
    setSaid(t(says, { name }));
  }
  function drop(chip: Chip | undefined) {
    if (chip) put(without(chips, chip), "find.removed", nameOf(chip));
    input.current?.focus();
  }
  /** Looks through the filters: all five kinds, or the values of one. */
  function level(next: FilterOf | null) {
    setFilter({ aside: words.trimEnd(), of: next });
    setWords("");
  }
  /** The filters go, the words come back. */
  function back() {
    setFilter(null);
    setWords(words);
  }
  function turn(id: Section) {
    if (choosing) back();
    setSection(id);
    setMoved(null);
    setMany(MANY);
  }
  function more(then: "next" | null) {
    early.current = then;
    setMoved(chosen?.id ?? null);
    setMany(MOST);
  }

  function go(page: Page, far: boolean, row?: Row) {
    findWindow.close(() => {
      if (tab || far) beside(router, page, { go: true, name: row?.name, mark: row && markOf(row) });
      else reach(router, page);
    });
  }
  /** All results: words lead to the page of results, chips alone to the list of records with the same chips. */
  function every(far: boolean) {
    const q = words.trim();
    if (q) go({ to: "/search", search: { q, ...toSearch(chips) } }, far);
    else if (chips.length) go({ to: "/records", search: toRecords(chips) }, far);
  }
  function pick(row: Row | undefined, far: boolean) {
    if (!row || row.off) return;
    if (row.into) return level(row.into);
    if (row.chip) {
      back();
      if (row.on) put(without(chips, row.chip), "find.removed", row.name);
      else put(withChip(chips, row.chip), "find.added", row.name);
    } else if (row.clear) {
      back();
      put([], "find.cleared");
    } else if (row.wide) {
      setSection("all");
      if (chips.length) put([], "find.cleared");
    } else if (row.every) every(far);
    else if (row.page) go(row.page, far, row);
    else if (row.make) go(row.make(), far);
    else findWindow.close(row.run);
  }
  /** One step back: the letters of a filter, its kind, the filters, a sign, the words, the window. */
  function stepBack() {
    if (filter) {
      if (text) setWords("");
      else if (filter.of) level(null);
      else back();
    } else if (sign?.word) setPlain(sign.at);
    else if (sign) setWords(words.trimEnd());
    else if (text) setWords("");
    else return findWindow.close();
    input.current?.focus();
  }
  function step(by: 1 | -1) {
    const at = chosen ? free.indexOf(chosen) : -1;
    if (by === 1 && at === free.length - 1 && !choosing && answer.more) return more("next");
    const next = at < 0 ? free.at(by === 1 ? 0 : -1) : free.at((at + by) % free.length);
    if (!next) return;
    setMoved(next.id);
    if (next === rows[0] && list.current) list.current.scrollTop = 0;
    else document.getElementById(`${ROW}${rows.indexOf(next)}`)?.scrollIntoView?.({ block: "nearest" });
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    // Enter and the arrows belong to the letter that is being composed
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const far = e.ctrlKey || e.metaKey;
    const { selectionStart, selectionEnd } = e.currentTarget;
    const across = ACROSS[e.key];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") step(e.key === "ArrowDown" ? 1 : -1);
    else if (across && !text && !choosing && !far && !e.altKey) turn(beyond(sections, sec, across));
    else if (e.key === "Backspace" && chips.length && !selectionStart && !selectionEnd) drop(chips.at(-1));
    else if (e.key !== "Enter") return;
    else if (choosing) pick(chosen, far);
    else if (e.shiftKey) every(far);
    else if (answer.behind && !kept) early.current = far ? "beside" : "open";
    else if (chosen) pick(chosen, far);
    else if (answer.fail) answer.retry();
    e.preventDefault();
  }
  function onTabKey(e: KeyboardEvent) {
    const across = ACROSS[e.key];
    if (across) turn(beyond(sections, sec, across));
    else if (e.key === "Home") turn("all");
    else if (e.key === "End") turn(sections.at(-1) ?? "all");
    else if (e.key === "ArrowDown") input.current?.focus();
    else {
      // a letter goes into the field
      const letter = e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (letter) input.current?.focus();
      return;
    }
    e.preventDefault();
  }

  const hint = filter
    ? t(filter.of ? `find.by.${filter.of}` : "filters.title")
    : t(tab ? "find.in_tab" : "find.placeholder");
  const combobox = {
    role: "combobox",
    "aria-expanded": true,
    "aria-controls": LIST,
    "aria-autocomplete": "list",
    "aria-activedescendant": chosen && `${ROW}${rows.indexOf(chosen)}`,
    "aria-label": hint,
  } as const;
  /** The focus stays in the field: a press beside a button takes it nowhere, a press on its line puts it there. */
  const frame = {
    onKeyDown: (e: KeyboardEvent) => {
      // a letter pressed on a button here is no key of the page under the window
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
      if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      stepBack();
    },
    onMouseDown: (e: MouseEvent) => {
      const el = e.target as Element;
      if (el.closest("button, input")) return;
      e.preventDefault();
      if (el.closest(".fwin__field")) input.current?.focus();
    },
  };
  const rowAt = (e: SyntheticEvent) => {
    const el = (e.target as Element).closest('[role="option"]');
    return el ? rows[Number(el.id.slice(ROW.length))] : undefined;
  };
  /** Where the pointer was: a list that moves under a resting pointer changes no choice. */
  const rested = useRef<string | null>(null);
  const pointer = {
    onPointerMove: (e: PointerEvent) => {
      const at = `${e.clientX} ${e.clientY}`;
      const moves = e.pointerType !== "touch" && rested.current !== null && rested.current !== at;
      rested.current = at;
      const row = moves ? rowAt(e) : undefined;
      if (row && !row.off && row !== chosen) setMoved(row.id);
    },
    onClick: (e: MouseEvent) => pick(rowAt(e), e.ctrlKey || e.metaKey),
    // the middle button opens tabs behind this one, one after another; a browser would go to each
    onAuxClick: (e: MouseEvent) => {
      const row = e.button === 1 && inApp ? rowAt(e) : undefined;
      if (row?.page) beside(router, row.page, { go: false, name: row.name, mark: markOf(row) });
    },
    onScroll: () => {
      const el = list.current;
      if (!el || choosing || !answer.more || el.scrollTop + el.clientHeight < el.scrollHeight - 80) return;
      more(null);
    },
  };

  let n = 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: the landmark of the search; <search> is not read everywhere yet
    <div {...frame} role="search" className="fwin__box">
      <div className="fwin__field">
        <Icon name="search" />
        <div ref={line} className="fwin__line">
          <span ref={set} className="fwin__chips">
            {chips.map((chip) => (
              <FilterChip
                key={chipId(chip)}
                writer={chip.of === "author" ? chip.value : undefined}
                onRemove={() => drop(chip)}
              >
                {nameOf(chip)}
              </FilterChip>
            ))}
          </span>
          <input
            {...combobox}
            ref={input}
            type="text"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={LETTERS}
            placeholder={hint}
            value={text}
            onChange={(e) => type(e.target.value, e.target.selectionStart ?? e.target.value.length)}
            onKeyDown={onKey}
          />
          <span ref={ghosts} className="fwin__ghosts" aria-hidden="true" />
        </div>
      </div>
      <div className="fwin__secs">
        <div ref={tabs} className="fwin__tabs" role="tablist" aria-label={t("find.where")}>
          <SelectionPill
            className="chosen-mark"
            selected={choosing ? null : sec}
            among={sections.join(" ")}
          />
          {sections.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="fwin__sec"
              data-sec={id}
              data-pill-key={id}
              aria-selected={id === sec}
              tabIndex={id === sec ? 0 : -1}
              onKeyDown={onTabKey}
              onClick={() => {
                turn(id);
                input.current?.focus();
              }}
            >
              {t(id === "actions" && tab ? "find.pages" : `find.${id}`)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="fwin__sec fwin__filter"
          aria-pressed={choosing}
          onClick={() => {
            if (choosing) back();
            else level(null);
            input.current?.focus();
          }}
        >
          <Icon name="funnel" />
          {t("filters.title")}
        </button>
      </div>
      {/* above the list, not in it: a list holds nothing but what can be chosen */}
      {!choosing && !waiting && answer.fail ? (
        <div className="fwin__say" role="alert">
          <p>{told(answer, t)}</p>
          <Button
            size="sm"
            variant="secondary"
            isPending={answer.busy}
            onPress={() => {
              answer.retry();
              input.current?.focus();
            }}
          >
            {t("find.retry")}
          </Button>
        </div>
      ) : (
        note && <p className="fwin__say">{note}</p>
      )}
      <div
        {...pointer}
        ref={list}
        id={LIST}
        role="listbox"
        aria-label={t("find.window")}
        className="fwin__list"
      >
        <div
          key={choosing ? "filters" : "rows"}
          className="fwin__rows"
          data-soft={chose.current || undefined}
        >
          {waiting &&
            GREY.map((width) => (
              <div key={width} className="fwin__grey waits" aria-hidden="true">
                <i />
                <i style={{ width: `${width}rem` }} />
              </div>
            ))}
          {groups.map((g) => (
            // biome-ignore lint/a11y/useSemanticElements: a part of a list, not of a form
            <div
              key={g.id}
              role="group"
              className="fwin__group"
              data-last={g.last}
              aria-labelledby={g.name && `find-in-${g.id}`}
            >
              {g.name && (
                <div id={`find-in-${g.id}`} className="fwin__head" role="presentation">
                  {g.name}
                </div>
              )}
              {g.rows.map((row) => (
                <Line
                  key={row.id}
                  row={row}
                  id={`${ROW}${n++}`}
                  chosen={row === chosen}
                  letters={choosing || g.last ? "" : answer.text}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <Foot answer={answer} choosing={choosing} chosen={chosen} tab={tab} typed={!!text} />
      <IconButton
        icon="cross"
        label={t("window.close")}
        className="fwin__x"
        tipOnFocus
        onPress={() => findWindow.close()}
      />
      <span className="sr-only" role="status">
        {said}
      </span>
    </div>
  );
}
