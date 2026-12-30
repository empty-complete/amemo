// Пояснение за кружком «i» или «!»: всплывает по наведению, фокусу и нажатию, закрывается уходом, Esc, прокруткой и
// повторным нажатием. Кружок без кнопки — Sign: перед словами о неудаче.
// Текст всегда в DOM (role=tooltip) и связан с кнопкой aria-describedby, так что чтец слышит его и без всплытия.
import { useExitAnimation } from "@react-aria/utils";
import { Fragment, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./ui.css";

/** info — a plain explanation; warning — look here (yellow); error — it did not work (red). */
export type InfoTone = "info" | "warning" | "error";
/** The name of the button; a warning and an error are called as in the text of a record. */
const NAMES: Record<InfoTone, string> = {
  info: "ui.info",
  warning: "text.callout.warning",
  error: "text.callout.error",
};
/** By the mouse the words come after a moment, so a pointer on its way opens nothing, and stay while it goes to them. */
const HOVER_MS = 150;
const LEAVE_MS = 140;

/** The round sign alone. Its letter is drawn by ui.css, in the middle of the ring: there is no text to be read. */
export function Sign({ tone = "error" }: { tone?: InfoTone }) {
  return <span className="roundsign" data-tone={tone} aria-hidden="true" />;
}

/** The words of a hint: a new line stays a new line, «**words**» are a heading. */
function lines(words: ReactNode): ReactNode {
  if (typeof words !== "string" || !/\n|^\*\*/.test(words)) return words;
  return words.split("\n").map((line, i) => {
    const head = /^\*\*(.+)\*\*$/.exec(line);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one text never change places
      <Fragment key={i}>
        {i > 0 && " "}
        <span className="infotip__line">{head ? <b>{head[1]}</b> : line}</span>
      </Fragment>
    );
  });
}

export function InfoTip({
  children,
  tone = "info",
  label,
  align = "start",
  place = "below",
  inside,
  named,
  id: given,
}: {
  children: ReactNode;
  tone?: InfoTone;
  /** accessible name of the button; by default «Подсказка», «Внимание» or «Ошибка» */
  label?: string;
  /** which edge of the bubble lines up with the button */
  align?: "start" | "end";
  place?: "above" | "below";
  /** The mark stands inside of a button or a link (a row of a list): it is no button of its own and answers a mouse
   * and a finger only. The row says the words to a reader itself. */
  inside?: boolean;
  /** The text itself is the name of the button: a reader hears it once (Why.tsx). */
  named?: string;
  /** id of the text, for aria-describedby elsewhere (the capture field) */
  id?: string;
}) {
  const { t } = useTranslation();
  const own = useId();
  const id = given ?? own;
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [focus, setFocus] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const open = hover || pinned || focus;
  const bubble = useRef<HTMLSpanElement>(null);
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  const over = (on: boolean) => {
    clearTimeout(wait.current);
    wait.current = setTimeout(() => setHover(on), on ? HOVER_MS : LEAVE_MS);
  };
  useEffect(() => () => clearTimeout(wait.current), []);
  const sign = <Sign tone={tone} />;
  // the bubble stays until it has faded out
  const leaving = useExitAnimation(bubble, open);
  // keep the bubble inside the window and inside the nearest clipping box (a scrolling dialog), with a margin:
  // narrower when the room is narrower, then moved sideways. It moves by left, not by a transform: the scrolling box
  // counts the untransformed place, which would add a horizontal scrollbar. Set on the element, before paint.
  useLayoutEffect(() => {
    const el = bubble.current;
    const mark = root.current;
    // closed, it keeps the place it had: it leaves from there
    if (!el || !mark || !open) return;
    mark.dataset.place = place;
    el.style.maxWidth = "";
    el.style.left = "";
    el.style.right = "";
    el.style.top = "";
    const margin = 16;
    let lo = margin;
    let hi = (document.documentElement.clientWidth || window.innerWidth) - margin;
    let roof = 0;
    let floor = document.documentElement.clientHeight || window.innerHeight;
    for (let p = mark.parentElement; p && p !== document.body; p = p.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(p);
      if (overflowX && overflowX !== "visible") {
        const left = p.getBoundingClientRect().left + p.clientLeft;
        lo = Math.max(lo, left + margin / 2);
        hi = Math.min(hi, left + p.clientWidth - margin / 2);
      }
      if (overflowY && overflowY !== "visible" && p.clientHeight) {
        const top = p.getBoundingClientRect().top + p.clientTop;
        roof = Math.max(roof, top);
        floor = Math.min(floor, top + p.clientHeight);
      }
    }
    if (el.getBoundingClientRect().width > hi - lo) el.style.maxWidth = `${Math.max(0, hi - lo)}px`;
    const r = el.getBoundingClientRect();
    const shift = r.right > hi ? Math.max(lo - r.left, hi - r.right) : r.left < lo ? lo - r.left : 0;
    const at = mark.getBoundingClientRect();
    // the bubble may begin at the words before the mark (Why.tsx)
    const from = (el.offsetParent ?? mark).getBoundingClientRect();
    if (shift) {
      el.style.left = `${r.left + shift - from.left}px`;
      el.style.right = "auto";
    }
    if (place === "above") return;
    const foot = el.closest(".modal")?.querySelector(".modal__foot")?.getBoundingClientRect();
    if (foot?.height) floor = Math.min(floor, foot.top);
    // On a narrow row a warning can stand immediately over the button that helps.
    let top = r.top;
    if (tone !== "info") {
      const row = mark.closest(".settings__row, .setitem, .setgroup__head");
      for (const control of row?.querySelectorAll(".button, .uisel, [role=switch], .fld") ?? []) {
        const b = control.getBoundingClientRect();
        if (!b.height || b.left >= r.right + shift || b.right <= r.left + shift) continue;
        if (b.top < top + r.height && b.bottom > top) top = b.bottom + 6;
      }
    }
    const above = at.top - 6 - roof;
    if (top + r.height > floor && (above >= r.height || above > floor - top)) {
      mark.dataset.place = "above";
    } else if (top > r.top) {
      el.style.top = `${top - from.top}px`;
    }
  }, [open, place, tone]);
  // the page moves under it: the words go
  useEffect(() => {
    if (!hover && !pinned) return;
    const scrolled = (e: Event) => {
      if (!(e.target as Node).contains(root.current)) return;
      setHover(false);
      setPinned(false);
    };
    document.addEventListener("scroll", scrolled, true);
    return () => document.removeEventListener("scroll", scrolled, true);
  }, [hover, pinned]);
  useEffect(() => {
    if (!pinned) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPinned(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinned(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [pinned]);
  return (
    <span
      ref={root}
      className="infotip"
      data-open={open || undefined}
      data-align={align}
      data-place={place}
      data-tone={tone}
      aria-hidden={inside || undefined}
      onPointerEnter={(e) => e.pointerType === "mouse" && over(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && over(false)}
    >
      {inside ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: a button inside of a button is not allowed
        // biome-ignore lint/a11y/useKeyWithClickEvents: the row around it has the words for the keyboard
        <span
          className="infotip__btn"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            // the row is not opened
            e.preventDefault();
            e.stopPropagation();
            setPinned((v) => !v);
          }}
        >
          {sign}
        </span>
      ) : (
        <button
          type="button"
          className="infotip__btn"
          aria-label={named ?? label ?? t(NAMES[tone])}
          aria-describedby={named ? undefined : id}
          aria-expanded={open}
          onClick={() => setPinned((v) => !v)}
          onFocus={(e) => setFocus(e.currentTarget.matches(":focus-visible"))}
          onBlur={() => {
            setFocus(false);
            setPinned(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              e.stopPropagation();
              e.preventDefault();
              setPinned(false);
              setFocus(false);
              clearTimeout(wait.current);
              setHover(false);
            }
          }}
        >
          {sign}
        </button>
      )}
      <span ref={bubble} id={id} role="tooltip" className="infotip__text" data-exiting={leaving || undefined}>
        {lines(children)}
      </span>
    </span>
  );
}
