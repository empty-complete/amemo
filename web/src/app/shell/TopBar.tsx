import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { placeStore, useWritePlace } from "../../features/write/place";
import { type CaptureCommands, QuickWrite } from "../../features/write/QuickWrite";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { MOD_KEY } from "../../ui/platform";
import { FirstRun } from "../first/FirstRun";
import { useHotkeys } from "../keys";
import { applyTheme, readTheme, resolveTheme } from "../theme";
import { findWindow } from "./find";
import { menuStore, useMenuOpen } from "./menu";
import { dragRegion, inApp, WindowControls } from "./WindowControls";

export function TopBar({ onMenu }: { onMenu?: () => void } = {}) {
  const { t } = useTranslation();
  const capture = useRef<CaptureCommands>(null);
  const navigate = useNavigate();
  const router = useRouter();
  const place = useWritePlace();
  const about = place.ref; // «о чём» — любая запись: объект — атом предустановленного вида
  useEffect(() => {
    placeStore.bindEditors({
      capture: () => {
        const home = document.querySelector<HTMLTextAreaElement>("textarea[data-home-input]");
        if (!menuStore.get() && home && home.getClientRects().length) home.focus();
        else capture.current?.open();
      },
      full: () => {
        // begun in a folder, it goes into the crystal of that page (routes/new.tsx); about a record, into the one of
        // that record (NewRecord). A crystal that is only looked at stays behind
        const { pathname, search: here } = router.state.location;
        const placed = (here as { folder?: string }).folder !== undefined || pathname === "/new";
        const search = about ? { about, crystal: undefined } : placed ? {} : { crystal: undefined };
        void navigate({ to: "/new", search: search as never });
      },
    });
    return () => placeStore.bindEditors(null);
  }, [navigate, about, router]);
  const menuOpen = useMenuOpen();
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const column = document.getElementById("sidebar");
    column?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target === menuButton.current || column?.contains(event.target)) {
        event.preventDefault();
        menuStore.set(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  useHotkeys({ focusSearch: findWindow.open });

  const toggleTheme = () => applyTheme(resolveTheme(readTheme()) === "dark" ? "light" : "dark");

  return (
    <header className="bar" data-app={inApp ? "tauri" : undefined} {...dragRegion}>
      <button
        type="button"
        ref={menuButton}
        className="iconbtn bar__menu"
        aria-label={t("nav.menu")}
        title={t("nav.menu")}
        aria-expanded={menuOpen}
        aria-controls="sidebar"
        onClick={() => {
          onMenu?.();
          menuStore.set(!menuOpen);
        }}
      >
        <Icon name={menuOpen ? "cross" : "menu"} />
        <span className="hide-s">{t("nav.menu")}</span>
      </button>
      {/* назад и вперёд по истории, как в Obsidian: в приложении у окна нет кнопок браузера */}
      <span className="hide-s">
        <span className="bar__nav">
          <button
            type="button"
            className="iconbtn"
            aria-label={t("nav.back")}
            title={t("nav.back")}
            onClick={() => router.history.back()}
          >
            <Icon name="chev" style={{ rotate: "180deg" }} />
          </button>
          <button
            type="button"
            className="iconbtn"
            aria-label={t("nav.forward")}
            title={t("nav.forward")}
            onClick={() => router.history.forward()}
          >
            <Icon name="chev" />
          </button>
        </span>
      </span>
      <Link to="/" search={{}} className="wordmark" aria-label={t("app.home")}>
        amemo
      </Link>
      <span id="status-keeper" />
      <button
        type="button"
        className="bar__search"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={findWindow.open}
      >
        <Icon name="search" />
        <span>{t("nav.find")}</span>
        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a drawn key takes no focus */}
        <kbd aria-hidden="true">{MOD_KEY}</kbd>
        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a drawn key takes no focus */}
        <kbd aria-hidden="true">K</kbd>
      </button>
      <div className="bar__end">
        <IconButton
          icon="remember"
          label={t("nav.write")}
          className="bar__write"
          aria-keyshortcuts="Control+N Meta+N"
          onPress={placeStore.openCapture}
        />
        <IconButton icon="theme" label={t("nav.theme")} className="hide-s" onPress={toggleTheme} />
      </div>
      <div className="bar__system">
        <WindowControls />
      </div>
      <QuickWrite ref={capture} about={about} />
      <FirstRun />
    </header>
  );
}
