import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Switch } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { ownerKey, useResult } from "../../features/chat/results";
import { showsMap } from "../../features/home/entry";
import { useProfileName } from "../../features/settings/profile";
import { settingsWindow, useCorePlugin } from "../../features/settings/store";
import { useOff } from "../../features/team/off";
import { ColumnGrip } from "../../ui/ColumnGrip";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { Icon } from "../../ui/icons";
import { useDarkTheme } from "../../ui/motion/effects";
import { Swap } from "../../ui/motion/Swap";
import { shortcuts } from "../shortcuts";
import { tabs } from "../tabs/store";
import { toggleTheme } from "../theme";
import { atButton, FrameMenu, type MenuPlace } from "./FrameMenu";
import { findWindow } from "./find";
import { authorOf, useLibraryAuthor, WRITERS, writersOf } from "./folderTree";
import { watchHolds } from "./hold";
import { Library } from "./Library";
import { menuStore, useMenuOpen } from "./menu";
import { useNewsCount } from "./news";
import { useRailDrawn } from "./sidebarRail";
import { useWidth } from "./width";
// shell.css first: the column rules below override its defaults
import "./shell.css";
import "./sidebar.css";

/** Левая колонка на всех экранах: поиск, места, библиотека, имя. Прокручивается только дерево; в низком окне и на
 * телефоне — всё между «Найти» и именем. Свёрнутая она полоса значков, в узком окне лежит над страницей. */
export function Sidebar({ chatOpen, onChat }: { chatOpen: boolean; onChat: () => void }) {
  const { t } = useTranslation();
  const rail = useRailDrawn();
  const open = useMenuOpen();
  const slim = useWidth() === "slim";
  const mapEnabled = useCorePlugin("map.home");
  const location = useRouterState({ select: (s) => s.location });
  // the narrow column goes when a page opens; the choice of authors only rewrites the address of the same step
  const step = tabs.slot(location.state);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every step of the way
  useEffect(() => menuStore.set(false), [step]);
  const column = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = column.current;
    if (!nav) return;
    const release = watchHolds(nav);
    // the row of the page that is open already: nothing opens, and the narrow column goes all the same
    const press = (e: MouseEvent) => {
      const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (plain && (e.target as Element).closest("a[href]")) menuStore.set(false);
    };
    nav.addEventListener("click", press);
    return () => {
      release();
      nav.removeEventListener("click", press);
    };
  }, []);
  const home = location.pathname === "/";
  const map = showsMap(location.search as Parameters<typeof showsMap>[0]);
  const session = useQuery(q.session());
  const badge = useQuery({
    queryKey: ["dialogue-badge", session.data?.base, session.data?.agent, auth.generation()],
    enabled: session.data?.owner === true,
    queryFn: async () => data(await api.GET("/catalyst/dialogue/badge")),
    retry: false,
    refetchInterval: 10000,
  });
  // what he has answered while nobody looked: the service knows of long work, this window of the talk
  const answer = useResult(ownerKey(session.data?.base, session.data?.agent));
  const unopened = Math.max((!badge.error && badge.data?.count) || 0, answer ? 1 : 0);
  const said = session.data?.owner ? unopened : 0;
  const unread = useNewsCount();
  const waits = unread > 0 && t("nav.wait", { n: unread });
  const { name } = useProfileName();
  const initial = Array.from(name)[0]?.toLocaleUpperCase();
  const profile = name ? `${name}, ${t("settings.profile")}` : t("settings.profile");
  // the hint tells the name only when it is not seen: in the strip of icons, or cut
  const label = (text: string) => ({ "aria-label": text, "data-tip": rail ? text : "" });
  const word = (text: string) => (
    <span className="sidebar__label" data-name>
      {text}
    </span>
  );
  // a team server: Catalyst is off for everyone, writing for a reader (Session.off)
  const off = useOff();
  // «Документы» (lit-6): the person's own base only; a team server and its readers have no such page
  const own = !!session.data?.owner && !session.data?.role;
  return (
    <nav
      ref={column}
      id="sidebar"
      className="sidebar"
      tabIndex={-1}
      aria-label={t("nav.sections")}
      data-open={open || undefined}
      data-rail={rail || undefined}
    >
      <button
        type="button"
        className="sidebar__find"
        aria-keyshortcuts={shortcuts.find.aria}
        aria-haspopup="dialog"
        // the keys are seen beside the word: the name is the word itself, and a label only where it is not seen
        aria-label={rail ? t("nav.find") : undefined}
        data-tip={rail ? t("nav.find") : ""}
        onClick={findWindow.open}
      >
        <Icon name="search" />
        {word(t("nav.find"))}
        <small aria-hidden="true">{shortcuts.find.menu}</small>
      </button>
      <div className="sidebar__content">
        <ul className="sidebar__main">
          {!off.has("write") && (
            <li>
              <Link
                to="/"
                search={{}}
                activeOptions={{ exact: true }}
                aria-current={home && !map ? "page" : undefined}
                {...label(t("nav.capture"))}
              >
                <Icon name="note" />
                {word(t("nav.capture"))}
              </Link>
            </li>
          )}
          {mapEnabled && (
            <li>
              <Link
                to="/"
                search={{ view: "map" }}
                activeOptions={{ exact: true }}
                aria-current={home && map ? "page" : undefined}
                {...label(t("map.name"))}
              >
                <Icon name="mapNodes" />
                {word(t("map.name"))}
              </Link>
            </li>
          )}
          {!off.has("catalyst") && (
            <li>
              <button
                type="button"
                className="frow-btn sidebar__keeper"
                aria-expanded={chatOpen}
                aria-controls={chatOpen ? "agent-chat-panel" : undefined}
                {...label(t("chat.title"))}
                onClick={onChat}
              >
                {/* a circle, not a number: his panel begins with what he said */}
                <CatalystCrystal size={20} still decorative dot={said > 0 ? "new" : undefined} />
                {word(t("chat.title"))}
                {said > 0 && (
                  <span className="sr-only" role="status" aria-label={t("dialogue.badge", { count: said })} />
                )}
              </button>
            </li>
          )}
          <li>
            <Link
              to="/news"
              className="sidebar__news"
              aria-current={location.pathname === "/changes" ? "page" : undefined}
              {...label(t("nav.news"))}
              aria-label={rail ? [t("nav.news"), waits].filter(Boolean).join(", ") : undefined}
            >
              <Icon name="bell" />
              {word(t("nav.news"))}
              {waits && !rail && <span className="sr-only">, {waits}</span>}
              {unread > 0 && (
                <span className={rail ? "sidebar__dot" : "n"} aria-hidden="true">
                  {!rail && <Swap>{unread > 9 ? "9+" : unread}</Swap>}
                </span>
              )}
            </Link>
          </li>
          {own && (
            <li>
              <Link to="/documents" {...label(t("nav.documents"))}>
                <Icon name="file" />
                {word(t("nav.documents"))}
              </Link>
            </li>
          )}
          <li className="sidebar__library-rail">
            <Link to="/records" activeOptions={{ exact: true }} {...label(t("nav.library"))}>
              <Icon name="folder" />
              {word(t("nav.library"))}
            </Link>
          </li>
        </ul>
        <Library />
        {/* a phone has no menu «…»: what it needs of it stands at the end of the column */}
        {slim && <ThemeRow />}
      </div>
      <div className="sidebar__foot">
        <button
          className="profile-link"
          type="button"
          aria-label={profile}
          data-tip={rail ? name || t("settings.profile") : ""}
          onClick={() => settingsWindow.open()}
        >
          <span className="profile-initial" aria-hidden="true" data-initial={initial}>
            {!initial && <Icon name="user" />}
          </span>
          {word(name || t("settings.profile"))}
        </button>
        <AuthorFilter />
      </div>
      {!rail && (
        <ColumnGrip
          name="--folders-w"
          label={t("folders.width")}
          min={180}
          max={520}
          initial={248}
          className="sidebargrip"
        />
      )}
    </nav>
  );
}

function ThemeRow() {
  const { t } = useTranslation();
  const dark = useDarkTheme();
  return (
    <Switch className="sidebar__theme" isSelected={dark} onChange={toggleTheme}>
      <Icon name="theme" />
      <span>{t("menu.dark")}</span>
      <i aria-hidden="true" />
    </Switch>
  );
}

/** Whose records the whole program shows: several authors at once, the menu stays open; «Все» takes the choice off. */
export function AuthorFilter() {
  const { t } = useTranslation();
  const [author, setAuthor] = useLibraryAuthor();
  const [place, setPlace] = useState<MenuPlace | null>(null);
  const writers = writersOf(author);
  const who = writers.map((w) => t(`search.scope_${w}`)).join(", ") || t("search.scope_all");
  const rows = [
    {
      id: "all",
      label: t("search.scope_all"),
      checked: !writers.length,
      stays: true,
      run: () => setAuthor("all"),
    },
    ...WRITERS.map((w) => ({
      id: w,
      label: t(`search.scope_${w}`),
      checked: writers.includes(w),
      stays: true,
      run: () => setAuthor(authorOf(writers.includes(w) ? writers.filter((x) => x !== w) : [...writers, w])),
    })),
  ];
  return (
    <>
      <button
        type="button"
        className="iconbtn sidebar__author"
        aria-label={t("library.whose", { who })}
        data-tip={t("search.scope")}
        aria-haspopup="menu"
        aria-expanded={!!place}
        data-active={writers.length > 0 || undefined}
        onClick={(e) => setPlace(atButton(e))}
      >
        <Icon name="funnel" />
      </button>
      <FrameMenu
        place={place}
        label={t("search.scope")}
        rows={rows}
        onClose={() => setPlace(null)}
        placement="top end"
        className="fmenu--who"
      />
    </>
  );
}
