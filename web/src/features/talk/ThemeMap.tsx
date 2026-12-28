// The themes of a long talk: a dash for each at the right, and their names when one asks for them.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { Theme } from "./rows";

/** The pointer has to stay that long: it only passes on its way to the scrollbar. */
const STAYS = 150;

export function ThemeMap({
  themes,
  now,
  step,
  go,
}: {
  themes: readonly Theme[];
  /** The one that is read. */
  now: number;
  /** From dash to dash, px. */
  step: number;
  /** byKey: the cursor goes along, to the question. */
  go: (at: number, byKey: boolean) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const strip = useRef<HTMLButtonElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** A finger gets the names first, a mouse goes at once. */
  const touched = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const rows = () => [...(names.current?.querySelectorAll<HTMLElement>("button") ?? [])];
  const close = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  const show = () => {
    flushSync(() => setOpen(true));
    rows()[now]?.focus({ preventScroll: true });
    rows()[now]?.scrollIntoView?.({ block: "nearest" });
  };
  const leave = () => {
    close();
    strip.current?.focus({ preventScroll: true });
  };
  const keys = (e: KeyboardEvent) => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" && open) leave();
    else if (at < 0) return;
    else if (e.key === "ArrowDown") all[(at + 1) % all.length]?.focus();
    else if (e.key === "ArrowUp") all[(at - 1 + all.length) % all.length]?.focus();
    else if (e.key === "Home") all[0]?.focus();
    else if (e.key === "End") all.at(-1)?.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <nav
      className="tmap"
      aria-label={t("talk.map")}
      onKeyDownCapture={keys}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setOpen(true), STAYS);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") close();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <button
        ref={strip}
        type="button"
        className="tmap__strip"
        aria-label={t("talk.themes")}
        aria-expanded={open}
        onPointerDown={(e) => {
          touched.current = e.pointerType === "touch";
        }}
        onClick={(e) => {
          const dash = e.target instanceof Element && e.target.closest<HTMLElement>("[data-at]");
          if (e.detail === 0 || touched.current) {
            if (open) leave();
            else show();
          } else if (dash) {
            close();
            go(Number(dash.dataset.at), false);
          }
        }}
      >
        {themes.map((theme, at) => (
          <i
            key={theme.id}
            className="tmap__dash"
            data-at={at}
            data-now={at === now || undefined}
            style={{ height: step }}
          />
        ))}
      </button>
      <div ref={names} className="tmap__names" hidden={!open}>
        {themes.map((theme, at) => (
          <button
            key={theme.id}
            type="button"
            className="tmap__name"
            aria-current={at === now ? "location" : undefined}
            onClick={(e) => {
              close();
              go(at, e.detail === 0);
            }}
          >
            <span>{theme.name}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
