// The talk itself: days, exchanges, he under the last of them, and what goes round them, the map of the themes and the
// way to the newest.
import {
  type FocusEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { PendingDecisions } from "../chat/PendingDecisions";
import { Exchange } from "./Exchange";
import { Flight } from "./Flight";
import { begunOf, daysOf, type Job, type Row, stepOf, themesOf } from "./rows";
import { useScroll } from "./scroll";
import { ThemeMap } from "./ThemeMap";
import { useTools } from "./tools";
import { dayOf } from "./when";

/** From three themes on a map helps. */
const THEMES = 3;
/** The size of the figure beside a bubble: a list lower than that is not drawn yet. */
const TALL = 40;

export function TalkList({
  rows,
  jobs,
  text,
  asked,
  opened,
  off,
  way,
  show,
  him,
  next,
}: {
  rows: readonly Row[];
  jobs: readonly Job[];
  /** What he has written so far for the last question. */
  text?: string;
  /** The question on its way from this window. */
  asked?: { id: string; at: string };
  /** The question the talk was opened for. */
  opened: string | null;
  off: boolean;
  /** Where he stands: another word is another place. */
  way: string;
  /** How a card is brought into view, for those who hold one. */
  show: RefObject<((el: HTMLElement) => void) | null>;
  him: ReactNode;
  /** Questions to go on with. */
  next: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { field, thread, scope } = useTools();
  const log = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const themes = useMemo(() => themesOf(rows), [rows]);
  const days = useMemo(() => daysOf(rows), [rows]);
  const begun = useMemo(() => begunOf(rows), [rows]);
  const scroll = useScroll({ log, list, end }, themes, asked, opened);
  show.current = scroll.reveal;

  // one bubble is a stop of Tab: the one the cursor was on, else the last
  const [stop, setStop] = useState<string>();
  const bubbles = () => [...(log.current?.querySelectorAll<HTMLElement>("[data-bubble]") ?? [])];
  useLayoutEffect(() => {
    const all = bubbles();
    const one = all.find((el) => el.dataset.bubble === stop) ?? all.at(-1);
    for (const el of all) el.tabIndex = el === one ? 0 : -1;
  });
  const onFocus = (e: FocusEvent) => {
    const name = e.target instanceof HTMLElement ? e.target.dataset.bubble : undefined;
    if (name) setStop(name);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!(e.target instanceof HTMLElement) || !e.target.dataset.bubble) return;
    const all = bubbles();
    const at = all.indexOf(e.target);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: all.length - 1 }[e.key];
    const el = to === undefined ? undefined : all[Math.max(0, to)];
    if (!el) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "nearest" });
  };
  const [step, setStep] = useState(16);
  const many = themes.length;
  useLayoutEffect(() => {
    const box = log.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const measure = () => box.clientHeight > TALL && setStep(stepOf(box.clientHeight, many));
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    measure();
    return () => watch.disconnect();
  }, [many]);

  return (
    <div className="talk__mid" data-empty={!rows.length || undefined} data-off={off || undefined}>
      <div ref={log} className="talk__log">
        <div ref={list} className="talk__list">
          <div role="log" aria-label={t("talk.list")} onFocus={onFocus} onKeyDown={onKeyDown}>
            {rows.length > 0 && (
              <ol>
                {rows.map((row, i) => (
                  <Fragment key={row.id}>
                    {days.has(row.id) && (
                      <li className="talk__day" data-day>
                        {dayOf(t, row.at, i18n.language)}
                      </li>
                    )}
                    <li className="talk__turn" data-turn={row.id}>
                      <Exchange
                        row={row}
                        last={i === rows.length - 1}
                        begun={begun.has(row.id)}
                        jobs={jobs}
                        text={i === rows.length - 1 ? text : undefined}
                      />
                    </li>
                  </Fragment>
                ))}
              </ol>
            )}
          </div>
          <PendingDecisions scope={scope} thread={thread} />
          <Flight way={way}>{him}</Flight>
          {next}
          <div ref={end} />
        </div>
      </div>
      {scroll.mapped && many >= THEMES && (
        <ThemeMap
          themes={themes}
          now={scroll.now}
          step={step}
          go={(at, byKey) => {
            scroll.toTheme(at, byKey);
            if (!byKey) field();
          }}
        />
      )}
      {scroll.far && (
        <IconButton
          className="talk__down"
          icon="toEnd"
          label={t("talk.newest")}
          placement="top"
          onPress={() => {
            scroll.toEnd();
            field();
          }}
        >
          {scroll.news && <i aria-hidden="true" />}
        </IconButton>
      )}
    </div>
  );
}
