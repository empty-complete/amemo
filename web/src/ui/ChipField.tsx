// Several choices as chips in one field, with a list that is searched by typing: the languages of scans, the
// filters of the lists. React Aria ComboBox with several values and a TagGroup in one box. A chosen option
// leaves the list and becomes a chip; Esc clears the text and closes the list, never the choice.
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Button,
  ComboBox,
  ComboBoxStateContext,
  Group,
  Header,
  Input,
  type Key,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  Tag,
  TagGroup,
  TagList,
  useFilter,
} from "react-aria-components";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { watchChips } from "./motion/chips";
import "./ui.css";
import "./chipfield.css";
import "./i18n/load";

export type ChipOption = {
  /** Unique over all groups of the field. */
  id: string;
  text: string;
  /** What the chip says when it is not the text of the list («Проект: Кампус»). */
  chip?: string;
  /** How many records have it. */
  count?: number;
  /** A muted word after the text, searched too: its other name, where it comes from. */
  note?: string;
  /** The tooltip, when the text itself is not enough. */
  hint?: string;
  /** Offered only to the one who types for it (a kind without records). */
  rare?: boolean;
  /** Does this instead of becoming a chip («С даты…» asks for the day). */
  onPick?: () => void;
};
export type ChipGroup = { id: string; title?: string; options: ChipOption[] };

/** The first options of each of several groups; «Ещё N» shows the next STEP of them. */
const FIRST = 5;
const STEP = 50;
/** The field grows to this many lines, then the chips that do not fit wait behind «Ещё N». */
const LINES = 3;
/** The two entries of the list that are not options. */
const MORE = "//more/";
const RETRY = "//retry";
/** With Shift they select the text; React Aria would choose the options they pass. */
const TEXT_KEYS = ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"];

const bare = (text: string) => text.replace(/^#/, "").toLowerCase();
/** React Aria's own search is off: ChipField searches the groups itself. */
const everything = () => true;

export function ChipField({
  label,
  groups,
  value,
  onChange,
  allLabel,
  loading,
  error,
  onRetry,
  onOpenChange,
  onSearch,
  free,
  none,
  disabled,
  required,
  lines = LINES,
}: {
  /** The accessible name of the field. */
  label: string;
  groups: ChipGroup[];
  value: string[];
  onChange: (value: string[]) => void;
  /** What the field says while nothing is chosen: «Все, кроме отклонённых», «Вид, тег, проект…». */
  allLabel?: string;
  /** Some options are still on their way. */
  loading?: boolean;
  /** Some options did not come: the list says so and offers onRetry; the chips stay in use. */
  error?: boolean;
  onRetry?: () => void;
  /** The list opens or closes: a field with many options loads them only then. */
  onOpenChange?: (open: boolean) => void;
  onSearch?: (text: string) => void;
  /** Nothing is offered, everything is typed (the address of a site): what the typed text means as a chip; null — it
   * is none, and the list says so with «none». */
  free?: (text: string) => string | null;
  /** What the list says when it has nothing. */
  none?: string;
  disabled?: boolean;
  /** The last choice cannot be taken away. */
  required?: boolean;
  /** One line in a row of settings; the chips that do not fit wait behind «Ещё N». */
  lines?: number;
}) {
  const { t, i18n } = useTranslation();
  const { contains } = useFilter({ sensitivity: "base" });
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  /** How many options «Ещё N» shows of a group, until the list closes. */
  const [limits, setLimits] = useState<Readonly<Record<string, number>>>({});
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const openList = useRef<() => void>(() => {});
  const goTo = useRef<string | null>(null);
  const touch = useRef(false);

  // the options of the list: not the chosen ones; the closest to the typed text first
  const typed = text.trim().replace(/^#/, "");
  useEffect(() => {
    onSearch?.(typed);
  }, [typed, onSearch]);
  const rank = (o: ChipOption) =>
    bare(o.text) === bare(typed) ? 0 : bare(o.text).startsWith(bare(typed)) ? 1 : 2;
  const own = typed && free ? free(typed) : null;
  const offered: ChipGroup[] = own ? [{ id: "own", options: [{ id: own, text: own }] }] : groups;
  const fits = (o: ChipOption) => !!own || (typed ? contains(`${o.text} ${o.note ?? ""}`, typed) : !o.rare);
  const sections = offered
    .map((g) => {
      const left = g.options.filter((o) => !value.includes(o.id) && fits(o));
      if (typed) left.sort((a, b) => rank(a) - rank(b));
      const limit = limits[g.id] ?? (groups.length > 1 ? FIRST : STEP);
      // «Ещё 1» would take the line of the one it hides
      const end = left.length > limit + 1 ? limit : left.length;
      return { ...g, options: left.slice(0, end), rest: left.slice(end) };
    })
    .filter((s) => s.options.length > 0);
  // Enter without an arrow takes the closest one of all groups
  const first = typed
    ? sections.flatMap((s) => s.options.slice(0, 1)).sort((a, b) => rank(a) - rank(b))[0]
    : undefined;

  const names = new Map(groups.flatMap((g) => g.options).map((o) => [o.id, o]));
  const nameOf = (id: string) => names.get(id)?.chip ?? names.get(id)?.text ?? id;
  const fixed = !!disabled || (!!required && value.length === 1);

  const add = (ids: string[]) => {
    setText("");
    const act = names.get(ids[0] ?? "")?.onPick;
    if (act) return act();
    setSaid(t("chips.added", { name: ids.map(nameOf).join(", ") }));
    onChange([...value, ...ids]);
  };
  const remove = (ids: string[]) => {
    const next = value.filter((id) => !ids.includes(id));
    if (fixed || (required && !next.length)) return;
    setSaid(t("chips.removed", { name: ids.map(nameOf).join(", ") }));
    onChange(next);
    // no chip is left to take the focus; a finger does not call the keyboard of a phone
    if (!next.length && !touch.current) input.current?.focus();
  };
  const pick = (keys: readonly Key[]) => {
    const ids = keys.map(String);
    if (ids.includes(RETRY)) return onRetry?.();
    const group = sections.find((s) => ids.includes(MORE + s.id));
    if (group) {
      goTo.current = group.rest[0]?.id ?? null;
      setLimits({ ...limits, [group.id]: group.options.length + STEP });
      return;
    }
    // Esc, Enter and leaving the field give the same choice back: nothing to change
    const fresh = ids.filter((id) => !value.includes(id));
    if (fresh.length) add(fresh);
  };

  // some lines of chips, then «Ещё N»: measured with the chips in the page, for every width, choice and name
  const [width, setWidth] = useState(0);
  const [full, setFull] = useState(false);
  const [fold, setFold] = useState({ key: "", fit: 0 });
  const key = [width, ...value.flatMap((id) => [id, nameOf(id)])].join("\n");
  const hidden = !full && fold.key === key ? value.length - fold.fit : 0;
  const shown = hidden ? value.slice(0, fold.fit) : value;
  const measure = useRef<() => boolean>(() => false);
  measure.current = () => {
    const chips = Array.from(list.current?.children ?? []) as HTMLElement[];
    const tops = [...new Set(chips.map((c) => c.offsetTop))].sort((a, b) => a - b);
    const last = tops[lines - 1];
    if (full || last === undefined || tops.length <= lines) return false;
    setFold({ key, fit: Math.max(1, chips.filter((c) => c.offsetTop <= last).length - 1) });
    return true;
  };
  useLayoutEffect(() => {
    if (!box.current || !list.current || !ghosts.current) return;
    return watchChips(box.current, list.current, ghosts.current, {
      // at once: a frame with a line too many is never painted
      fold: () => flushSync(() => measure.current()),
      width: setWidth,
    });
  }, []);
  // a narrower field changes nothing in the chips themselves, so the watch above does not see it
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for every width, choice and name
  useLayoutEffect(() => {
    measure.current();
  }, [key]);

  const wait = `${t("region.loading")}…`;
  const lastChip = () => list.current?.lastElementChild as HTMLElement | null | undefined;
  const back = () => {
    // never a chip that is out of sight
    if (hidden) setFull(true);
    else if (value.length) remove(value.slice(-1));
  };
  const item = (o: ChipOption) => (
    <ListBoxItem key={o.id} id={o.id} textValue={o.text} className="crymenu__item">
      <span className="crymenu__name" data-tip={o.hint ?? ""} data-quiet={o.count === 0 || undefined}>
        {o.text}
        {o.note && <span className="chipfield__note"> · {o.note}</span>}
      </span>
      {o.count !== undefined && (
        <span className="chipfield__count">{o.count.toLocaleString(i18n.language)}</span>
      )}
    </ListBoxItem>
  );
  const more = (s: (typeof sections)[number]) =>
    s.rest.length > 0 && (
      <ListBoxItem
        key={MORE + s.id}
        id={MORE + s.id}
        textValue={t("chips.more", { count: s.rest.length })}
        className="crymenu__item chipfield__more"
      >
        {t("chips.more", { count: s.rest.length })}
      </ListBoxItem>
    );
  return (
    <Group
      ref={box}
      role="presentation"
      className="chipfield"
      data-one={lines === 1 || undefined}
      isDisabled={disabled}
      onPointerDownCapture={(e) => {
        touch.current = e.pointerType === "touch";
      }}
      // a press beside the chips is a press on the field
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget || disabled) return;
        e.preventDefault();
        input.current?.focus();
        openList.current();
      }}
      onKeyDownCapture={(e) => {
        touch.current = false;
        if (e.key !== "ArrowRight" || e.target !== lastChip()) return;
        e.preventDefault();
        e.stopPropagation();
        input.current?.focus();
      }}
      // Esc closes the list, not the window the field stands in
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) e.stopPropagation();
      }}
    >
      <TagGroup
        aria-label={label}
        className="chipfield__chips"
        onRemove={fixed ? undefined : (keys) => remove([...keys].map(String))}
      >
        <TagList ref={list} className="chipfield__chips">
          {shown.map((id) => (
            <Tag key={id} id={id} textValue={nameOf(id)} className="chipfield__chip">
              {({ allowsRemoving }) => (
                <>
                  <span className="chipfield__text" data-tip={names.get(id)?.hint ?? ""}>
                    {nameOf(id)}
                  </span>
                  {allowsRemoving && (
                    <Button slot="remove" aria-label={t("chips.remove")} className="chipfield__x">
                      <Icon name="close" size={12} />
                    </Button>
                  )}
                </>
              )}
            </Tag>
          ))}
        </TagList>
      </TagGroup>
      {hidden > 0 && (
        <Button
          className="chipfield__rest"
          onPress={() => {
            setFull(true);
            // the button goes away with the press: its focus goes to the text
            if (!touch.current) input.current?.focus();
          }}
        >
          {t("chips.more", { count: hidden })}
        </Button>
      )}
      <ComboBox
        aria-label={label}
        className="chipfield__box"
        selectionMode="multiple"
        value={value}
        onChange={pick}
        inputValue={text}
        onInputChange={(v) => {
          setText(v);
          if (v && !open) openList.current();
        }}
        onOpenChange={(now) => {
          setOpen(now);
          onOpenChange?.(now);
          if (now) return;
          setText("");
          setLimits({});
        }}
        // the list opens on a press, on ↓ and on typing (above), never by itself
        menuTrigger="manual"
        defaultFilter={everything}
        allowsEmptyCollection
        isDisabled={disabled}
      >
        {/* the list measures the whole box, not this part of it (triggerRef below) */}
        <Group role="presentation" className="chipfield__in">
          <Typing
            input={input}
            openList={openList}
            goTo={goTo}
            disabled={!!disabled}
            typed={typed}
            chosen={value.map(nameOf).join(", ")}
            placeholder={value.length ? undefined : allLabel}
            onEnter={() => first && add([first.id])}
            onBack={back}
            onLeft={() => lastChip()?.focus()}
          />
          <Button className="chipfield__open">
            <Icon name="down" size={12} />
          </Button>
        </Group>
        <Popover className="crymenu chipfield__menu" triggerRef={box} placement="bottom start" offset={4}>
          <ListBox
            aria-label={label}
            className="crymenu__list"
            renderEmptyState={() => (
              <span className="chipfield__state">
                {loading ? wait : (none ?? t(typed ? "chips.none" : "chips.all"))}
              </span>
            )}
          >
            {sections.map((s) =>
              s.title ? (
                <ListBoxSection key={s.id} id={`//${s.id}`}>
                  <Header className="uisel__header">{s.title}</Header>
                  {s.options.map(item)}
                  {more(s)}
                </ListBoxSection>
              ) : (
                [...s.options.map(item), more(s)]
              ),
            )}
            {error && (
              <ListBoxItem
                id={RETRY}
                textValue={`${t("chips.failed")} ${t("region.retry")}`}
                isDisabled={!onRetry}
                className="crymenu__item"
              >
                <span className="crymenu__name chipfield__note">{t("chips.failed")}</span>
                {onRetry && <span className="chipfield__more">{t("region.retry")}</span>}
              </ListBoxItem>
            )}
          </ListBox>
          {loading && sections.length > 0 && <span className="chipfield__state">{wait}</span>}
        </Popover>
      </ComboBox>
      {/* what a press did, for a screen reader; the open list hides everything that is not marked so */}
      <span className="sr-only" aria-live="polite" data-live-announcer="true">
        {said}
      </span>
      <span ref={ghosts} aria-hidden="true" className="chipfield__ghosts" />
    </Group>
  );
}

/** The text of the field: inside the ComboBox, to open its list and to answer the keys React Aria leaves. */
function Typing({
  input,
  openList,
  goTo,
  disabled,
  typed,
  chosen,
  placeholder,
  onEnter,
  onBack,
  onLeft,
}: {
  input: RefObject<HTMLInputElement | null>;
  openList: RefObject<() => void>;
  /** The option the highlight moves to when it is in the list: the first one behind «Ещё N». */
  goTo: RefObject<string | null>;
  disabled: boolean;
  typed: string;
  chosen: string;
  placeholder?: string;
  onEnter: () => void;
  onBack: () => void;
  onLeft: () => void;
}) {
  const state = useContext(ComboBoxStateContext);
  const show = useCallback(() => state?.open(null, "manual"), [state]);
  useEffect(() => {
    // React Aria renders the field once more, hidden and without a state, to read the options
    if (!state) return;
    openList.current = show;
    if (disabled && state.isOpen) state.close();
    if (goTo.current && state.collection.getItem(goTo.current)) {
      state.selectionManager.setFocusedKey(goTo.current);
      goTo.current = null;
    }
  });
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!state || e.nativeEvent.isComposing) return;
    const empty = e.currentTarget.value === "";
    const whole = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a";
    if (whole || (e.shiftKey && TEXT_KEYS.includes(e.key))) e.stopPropagation();
    else if (e.key === "Enter" && state.isOpen && typed && state.selectionManager.focusedKey == null) {
      e.preventDefault();
      e.stopPropagation();
      onEnter();
    } else if (e.key === "Tab") {
      // Tab goes on: it does not take the option the pointer happens to rest on
      state.selectionManager.setFocusedKey(null);
    } else if (e.key === "Backspace" && empty && !e.repeat) onBack();
    else if (e.key === "ArrowLeft" && empty) onLeft();
  };
  return (
    <Input
      ref={input}
      className="chipfield__input"
      placeholder={placeholder}
      aria-description={chosen || undefined}
      spellCheck={false}
      onClick={show}
      onKeyDownCapture={onKey}
    />
  );
}
