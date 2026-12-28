// Пояснение за кружком «i»: всплывает по наведению, фокусу и нажатию, закрывается уходом, Esc и повторным нажатием.
// Текст всегда в DOM (role=tooltip) и связан с кнопкой aria-describedby, так что чтец слышит его и без всплытия.
import { useExitAnimation } from "@react-aria/utils";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "./icons";
import "./ui.css";

/** info — a plain explanation; warning — something here waits for the person; ok — it is in order. */
export type InfoTone = "info" | "warning" | "ok";
const TONE_ICON: Record<InfoTone, IconName> = { info: "info", warning: "alert", ok: "check" };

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
  /** accessible name of the button; by default «Подсказка» */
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
  const icon = <Icon name={TONE_ICON[tone]} size={15} />;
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
    const margin = 16;
    let lo = margin;
    let hi = document.documentElement.clientWidth - margin;
    let roof = 0;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowX === "visible") continue;
      const clip = p.getBoundingClientRect();
      const left = clip.left + p.clientLeft;
      roof = Math.max(roof, clip.top);
      lo = Math.max(lo, left + margin / 2);
      hi = Math.min(hi, left + p.clientWidth - margin / 2);
      break;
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
    // the buttons of a window stay free: a bubble that would lie on them opens above, when there is room
    const foot = el.closest(".modal")?.querySelector(".modal__foot");
    if (foot && r.bottom > foot.getBoundingClientRect().top && at.top - r.height > roof)
      mark.dataset.place = "above";
  }, [open, place]);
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
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(false)}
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
          {icon}
        </span>
      ) : (
        <button
          type="button"
          className="infotip__btn"
          aria-label={named ?? label ?? t("ui.info")}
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
              setHover(false);
            }
          }}
        >
          {icon}
        </button>
      )}
      <span ref={bubble} id={id} role="tooltip" className="infotip__text" data-exiting={leaving || undefined}>
        {children}
      </span>
    </span>
  );
}
