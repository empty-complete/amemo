// The panel at the right of a record (FINAL 5): its head is the names that have something to show, or the one name of
// what stands there, and the fold button of every such panel. Esc goes one step back, then folds it. On a phone it is a
// page of its own, with ‹ in place of that button.
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectionPill } from "../../ui/amorph/SelectionPill";
import { FoldPanel } from "../../ui/FoldPanel";
import { IconButton } from "../../ui/IconButton";
import { useAnew } from "../../ui/motion/useAnew";
import { useRoom } from "./room";
import type { Name } from "./usePanel";
import "./i18n/load";
import "./page.css";

/** One document beside a record that is only being written: there is nothing else to show. */
export function useBeside<T>(first: T | null = null) {
  const [place, setPlace] = useState<T | null>(first);
  const opener = useRef<Element | null>(null);
  const open = useCallback((next: T) => {
    const at = document.activeElement;
    // one place opened from another: the way back is that of the first one
    if (!at?.closest(".beside")) opener.current = at;
    setPlace(next);
  }, []);
  const close = useCallback(() => {
    setPlace(null);
    requestAnimationFrame(() => {
      const back = opener.current;
      opener.current = null;
      const now = document.activeElement;
      if (now && now !== document.body && !now.closest(".beside")) return;
      const menu = () => document.querySelector<HTMLElement>(".rec__tools [aria-haspopup]");
      (back instanceof HTMLElement && back.isConnected && back !== document.body ? back : menu())?.focus();
    });
  }, []);
  return { place, open, close };
}

/** «История · Источник · Окрестность»: one stop of Tab, ← → open the next one at once. */
export type Names = { all: readonly Name[]; now: Name; show: (name: Name) => void };

export function Beside({
  name,
  heading,
  names,
  actions,
  focus = 1,
  onBack,
  onFold,
  children,
}: {
  /** What stands there. */
  name: string;
  /** What the head shows instead of the plain name: a link to the document. */
  heading?: ReactNode;
  /** The names in the head: from two up. */
  names?: Names;
  actions?: ReactNode;
  /** Each new number brings the focus into the head; 0: it came by itself and takes nothing. */
  focus?: number;
  /** One step back, to what stood here before. */
  onBack?: () => void;
  /** own: by the button of the panel. */
  onFold: (own?: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const phone = useRoom() === "phone";
  const id = useId();
  const aside = useRef<HTMLElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const inside = useRef<HTMLDivElement>(null);
  useAnew(inside, name);
  const tabs = !phone && names && names.all.length > 1 ? names : undefined;
  const back = onBack ?? (phone ? onFold : undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another content under a plain name begins anew
  useEffect(() => {
    if (focus) row.current?.querySelector<HTMLElement>("[data-head]")?.focus({ preventScroll: true });
  }, [focus, tabs ? "" : name]);
  const away = useRef(back ?? onFold);
  away.current = back ?? onFold;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // a menu, a field and the open text take their Esc first
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const at = e.target instanceof Element ? e.target : null;
      if (at && !aside.current?.contains(at)) {
        const page = aside.current?.closest(".rec") ?? aside.current;
        // typed in the talk or in a window: it is not meant for this page
        if (page && !page.contains(at) && !at.contains(page)) return;
        if (page?.querySelector(".rec__page .editor")) return;
      }
      away.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const step = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!tabs || e.metaKey || e.ctrlKey || e.altKey) return;
    const { all, now, show } = tabs;
    const at = all.indexOf(now);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    const next = to === undefined ? undefined : all.at(to % all.length);
    if (!next) return;
    e.preventDefault();
    show(next);
    row.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  const here = tabs ? `${id}-${tabs.now}` : id;
  return (
    <aside className="beside" aria-labelledby={here} ref={aside}>
      <div className="beside__head" ref={row}>
        {back && <IconButton icon="back" label={t("nav.back")} onPress={() => back()} />}
        {tabs ? (
          <div className="beside__names" role="tablist" aria-label={t("page.panel.label")} onKeyDown={step}>
            <SelectionPill className="chosen-mark" selected={tabs.now} among={tabs.all.join(" ")} />
            {tabs.all.map((x) => (
              <button
                key={x}
                id={`${id}-${x}`}
                type="button"
                role="tab"
                data-tab={x}
                data-pill-key={x}
                data-head={x === tabs.now || undefined}
                aria-selected={x === tabs.now}
                aria-controls={`${id}-in`}
                tabIndex={x === tabs.now ? 0 : -1}
                onClick={() => tabs.show(x)}
              >
                {t(`page.panel.${x}`)}
              </button>
            ))}
          </div>
        ) : (
          <h2 id={id} data-head tabIndex={-1} data-tip={heading ? name : ""}>
            {heading ?? name}
          </h2>
        )}
        {actions}
        {!phone && <FoldPanel panel={`${id}-in`} name={name} keys="Esc" onPress={() => onFold(true)} />}
      </div>
      <div
        ref={inside}
        key={name}
        id={`${id}-in`}
        className="beside__in"
        {...(tabs ? { role: "tabpanel", "aria-labelledby": here } : {})}
      >
        {children}
      </div>
    </aside>
  );
}
