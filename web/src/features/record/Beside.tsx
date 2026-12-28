// The one place beside a record (FINAL 5): versions, a page of its source, «Сведения», near ones, its plain text. One
// stands at a time, ✕ and Esc close it, and the focus goes back to what opened it.
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import "./i18n/load";
import "./page.css";

/** What stands beside now. */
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

export function Beside({
  name,
  heading,
  actions,
  onClose,
  focused = true,
  children,
}: {
  name: string;
  /** What the head shows instead of the plain name: a link to the document. */
  heading?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  /** The head takes the focus when the place opens; off: what is inside does. */
  focused?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const aside = useRef<HTMLElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another content under the same head begins anew
  useEffect(() => {
    if (focused) head.current?.focus({ preventScroll: true });
  }, [name]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // a menu, a field and the open text take their Esc first
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const at = e.target instanceof Element ? e.target : null;
      if (at && !aside.current?.contains(at)) {
        const page = aside.current?.closest(".rec") ?? aside.current;
        // typed in the talk or in a window: it is not meant for this page
        if (page && !page.contains(at) && !at.contains(page)) return;
        if (page?.querySelector(".rec__page .editor")) return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside className="beside" aria-labelledby={id} ref={aside}>
      <div className="beside__head">
        <h2 id={id} ref={head} tabIndex={-1} data-tip={heading ? name : ""}>
          {heading ?? name}
        </h2>
        {actions}
        <IconButton icon="cross" label={t("page.close")} onPress={onClose} />
      </div>
      <div className="beside__in">{children}</div>
    </aside>
  );
}
