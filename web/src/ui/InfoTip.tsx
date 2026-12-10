// Пояснение за кружком «i»: всплывает по наведению, фокусу и нажатию, закрывается уходом, Esc и повторным нажатием.
// Текст всегда в DOM (role=tooltip) и связан с кнопкой aria-describedby, так что чтец слышит его и без всплытия.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import "./ui.css";

export function InfoTip({
  children,
  label,
  align = "start",
  place = "below",
  id: given,
}: {
  children: ReactNode;
  /** accessible name of the button; by default «Подсказка» */
  label?: string;
  /** which edge of the bubble lines up with the button */
  align?: "start" | "end";
  place?: "above" | "below";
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
  const [shift, setShift] = useState(0);
  // keep the bubble inside the window with the usual side margin
  useLayoutEffect(() => {
    if (!open) return setShift(0);
    const el = bubble.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const margin = 16;
    const right = r.right - (document.documentElement.clientWidth - margin);
    const left = margin - r.left;
    setShift(right > 0 ? -Math.min(right, Math.max(0, r.left - margin)) : left > 0 ? left : 0);
  }, [open]);
  useEffect(() => {
    if (!pinned) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPinned(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [pinned]);
  return (
    <span
      ref={root}
      className="infotip"
      data-open={open || undefined}
      data-align={align}
      data-place={place}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(false)}
    >
      <button
        type="button"
        className="infotip__btn"
        aria-label={label ?? t("ui.info")}
        aria-describedby={id}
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
        <Icon name="info" size={15} />
      </button>
      <span
        ref={bubble}
        id={id}
        role="tooltip"
        className="infotip__text"
        style={shift ? { transform: `translateX(${shift}px)` } : undefined}
      >
        {children}
      </span>
    </span>
  );
}
