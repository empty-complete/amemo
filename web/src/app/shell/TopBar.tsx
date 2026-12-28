import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { showsMap } from "../../features/home/entry";
import { useOff } from "../../features/team/off";
import { placeStore, useWritePlace } from "../../features/write/place";
import { type CaptureCommands, QuickWrite } from "../../features/write/QuickWrite";
import { Icon, type IconName } from "../../ui/icons";
import { covered } from "../covered";
import { FirstRun } from "../first/FirstRun";
import { useHotkeys } from "../keys";
import { shortcuts as k } from "../shortcuts";
import { useTabs } from "../tabs/store";
import { TabStrip } from "../tabs/TabStrip";
import { findWindow } from "./find";
import { foldColumn } from "./fold";
import { menuStore, useMenuOpen } from "./menu";
import { useNewsCount } from "./news";
import { ProgramMenu } from "./ProgramMenu";
import { useSidebarRail } from "./sidebarRail";
import { dragRegion, inApp, WindowControls } from "./WindowControls";
import { useWidth } from "./width";

/** Whether the page is the field of a new thought itself. */
const useCapturing = () =>
  useRouterState({
    select: ({ location }) =>
      location.pathname === "/" && !showsMap(location.search as Parameters<typeof showsMap>[0]),
  });

/** The head of the frame: everything in it stands on its place, the column open or folded. In a narrow window it takes
 * the magnifier and the quick note from the closed column. */
export function TopBar() {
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
        // under a window the field cannot be reached: the small one opens over it
        if (!covered() && !menuStore.get() && home && home.getClientRects().length) home.focus();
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
  useHotkeys({ focusSearch: findWindow.open });

  const width = useWidth();
  const slim = width === "slim";
  const menuOpen = useMenuOpen();
  const over = width !== "wide" && menuOpen;
  useEffect(() => {
    if (width === "wide") menuStore.set(false);
  }, [width]);
  useEffect(() => {
    if (!menuOpen) return;
    const column = document.getElementById("sidebar");
    // «Новая папка» opened it for its field: the focus is there already
    if (!column?.contains(document.activeElement)) column?.focus({ preventScroll: true });
    // whatever stands over the column (a menu, a window) takes its own Escape first
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      menuStore.set(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const rail = useSidebarRail();
  const shown = width === "wide" ? !rail : menuOpen;
  const news = useNewsCount();
  const off = useOff();
  const capturing = useCapturing();
  const fold = t(shown ? "nav.collapse" : "nav.expand");
  const parts: ReactNode[] = [
    <Link
      key="mark"
      to="/"
      search={{}}
      className="wordmark brand"
      aria-label={t("app.home")}
      data-tip={t("nav.capture")}
    >
      amemo
    </Link>,
    // a browser on a phone has its own menu; what it lacks stands at the end of the column
    (inApp || !slim) && <ProgramMenu key="menu" />,
  ];
  const foldButton = (
    <button
      key="fold"
      type="button"
      className="iconbtn bar__fold bar__menu"
      aria-label={fold}
      data-tip={fold}
      aria-expanded={shown}
      aria-controls="sidebar"
      aria-keyshortcuts={k.fold.aria}
      data-dot={(width !== "wide" && !menuOpen && news > 0) || undefined}
      onClick={foldColumn}
    >
      <Icon name="sidebar" />
    </button>
  );
  return (
    <header className="bar" data-app={inApp ? "tauri" : undefined} {...dragRegion}>
      {/* on a phone the button stands before the sign: the eye and Tab go the same way */}
      {slim ? [foldButton, ...parts] : [...parts, foldButton]}
      {inApp && !slim && <Steps />}
      {inApp && <TabStrip />}
      <span className="bar__gap" {...dragRegion} />
      {/* the place of Catalyst on a phone, which has no status bar (features/statusbar fills it) */}
      <span id="status-keeper" />
      {width !== "wide" && !(slim && over) && (
        <HeadButton
          icon="search"
          label={t("nav.find")}
          keys={k.find.aria}
          className="bar__find"
          onPress={findWindow.open}
        />
      )}
      {(width === "mid" || (slim && !inApp)) && !off.has("write") && (
        <HeadButton
          icon="note"
          label={t("nav.quick")}
          keys={k.capture.aria}
          className="bar__write"
          // its place stays: on «Запись» and beside the open column nothing in the head moves
          hidden={capturing || over}
          onPress={placeStore.openCapture}
        />
      )}
      <WindowControls />
      <QuickWrite ref={capture} about={about} />
      <FirstRun />
    </header>
  );
}

function HeadButton({
  icon,
  label,
  keys,
  className,
  hidden,
  onPress,
}: {
  icon: IconName;
  label: string;
  keys: string;
  className?: string;
  hidden?: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      className={className ? `iconbtn ${className}` : "iconbtn"}
      style={hidden ? { visibility: "hidden" } : undefined}
      aria-label={label}
      data-tip={label}
      aria-keyshortcuts={keys}
      onClick={onPress}
    >
      <Icon name={icon} />
    </button>
  );
}

/** Назад и вперёд по шагам вкладки: у окна приложения нет кнопок браузера. Идти некуда — кнопка бледная, но на месте. */
function Steps() {
  const { t } = useTranslation();
  const router = useRouter();
  const { tabs, front } = useTabs();
  const tab = tabs.find((other) => other.id === front);
  const at = tab?.index ?? 0;
  const step = (label: string, keys: string, can: boolean, go: () => void, turn?: string) => (
    <button
      type="button"
      className="iconbtn bar__step"
      aria-label={label}
      data-tip={label}
      aria-keyshortcuts={keys}
      aria-disabled={!can || undefined}
      onClick={() => can && go()}
    >
      <Icon name="arrow" style={turn ? { rotate: turn } : undefined} />
    </button>
  );
  return (
    <>
      {step(t("nav.back"), k.back.aria, at > 0, () => router.history.back())}
      {step(
        t("nav.forward"),
        k.forward.aria,
        at < (tab?.entries.length ?? 1) - 1,
        () => router.history.forward(),
        "180deg",
      )}
    </>
  );
}
