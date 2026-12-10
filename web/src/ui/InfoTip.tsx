// Пояснение за кружком «i»: всплывает по наведению, фокусу и нажатию, закрывается уходом, Esc и повторным нажатием.
// Текст всегда в DOM (role=tooltip) и связан с кнопкой aria-describedby, так что чтец слышит его и без всплытия.
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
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
      <span id={id} role="tooltip" className="infotip__text">
        {children}
      </span>
    </span>
  );
}
