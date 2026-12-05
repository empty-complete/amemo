import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CommandField } from "../../features/palette/CommandField";
import { UpdateBadge } from "../../features/updates/UpdateBadge";
import { placeStore, useWritePlace } from "../../features/write/place";
import { type CaptureCommands, QuickWrite } from "../../features/write/QuickWrite";
import { Icon } from "../../ui/icons";
import { MOD } from "../../ui/platform";
import { useHotkeys } from "../keys";
import { applyTheme, readTheme, resolveTheme } from "../theme";
import { menuStore, useMenuOpen } from "./menu";
import { dragRegion, inApp, WindowControls } from "./WindowControls";

export function TopBar({
  chatOpen,
  onChat,
  onMenu,
}: {
  chatOpen?: boolean;
  onChat?: () => void;
  onMenu?: () => void;
} = {}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const capture = useRef<CaptureCommands>(null);
  const navigate = useNavigate();
  const place = useWritePlace();
  const about = place.ref?.startsWith("ent:") ? place.ref : null;
  useEffect(() => {
    placeStore.bindEditors({
      capture: () => {
        const home = document.querySelector<HTMLTextAreaElement>("textarea[data-home-input]");
        if (!menuStore.get() && home && home.getClientRects().length) home.focus();
        else capture.current?.open();
      },
      full: () => navigate({ to: "/new", search: { about: about ?? undefined } as never }),
    });
    return () => placeStore.bindEditors(null);
  }, [navigate, about]);
  const menuOpen = useMenuOpen();
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const folders = document.getElementById("folders");
    folders?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target === menuButton.current || folders?.contains(event.target)) {
        event.preventDefault();
        menuStore.set(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  const focusSearch = () => input.current?.focus();
  useHotkeys({ focusSearch });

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
        aria-controls="folders"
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
            onClick={() => history.back()}
          >
            <Icon name="chev" style={{ rotate: "180deg" }} />
          </button>
          <button
            type="button"
            className="iconbtn"
            aria-label={t("nav.forward")}
            title={t("nav.forward")}
            onClick={() => history.forward()}
          >
            <Icon name="chev" />
          </button>
        </span>
      </span>
      {onChat && (
        <button
          type="button"
          className="iconbtn bar__chat"
          aria-label={t("capture.chat")}
          title={t("capture.chat")}
          aria-expanded={!!chatOpen}
          aria-controls={chatOpen ? "agent-chat-panel" : undefined}
          onClick={onChat}
        >
          <Icon name="chat" />
          <span className="hide-s">{t("capture.chat")}</span>
        </button>
      )}
      <Link to="/" search={{}} className="wordmark" aria-label={t("app.home")}>
        amemo
      </Link>
      {/* biome-ignore lint/a11y/useSemanticElements: role=search — стандартный ориентир; <search> ещё не во всех чтецах */}
      <div role="search" className="bar__searchwrap">
        <CommandField ref={input} />
      </div>
      <div className="bar__end">
        <button
          type="button"
          className="bar__write"
          aria-keyshortcuts="Control+N Meta+N"
          title={`${t("nav.write")}, ${MOD}N`}
          onClick={placeStore.openCapture}
        >
          {t("nav.write")}
        </button>
        <button type="button" className="iconbtn hide-s" aria-label={t("nav.theme")} onClick={toggleTheme}>
          <Icon name="theme" />
        </button>
      </div>
      <div className="bar__system">
        <UpdateBadge />
        <WindowControls />
      </div>
      <QuickWrite ref={capture} about={about} focusSearch={focusSearch} />
    </header>
  );
}
