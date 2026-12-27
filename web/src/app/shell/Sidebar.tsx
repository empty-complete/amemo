import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { showsMap } from "../../features/home/entry";
import { useRightsNotice } from "../../features/rights/rights";
import { ScopeSelect } from "../../features/search/ScopeSelect";
import { useProfileName } from "../../features/settings/profile";
import { settingsWindow, useCorePlugin } from "../../features/settings/store";
import { useOff } from "../../features/team/off";
import { ColumnGrip } from "../../ui/ColumnGrip";
import { Icon } from "../../ui/icons";
import { applyTheme, readTheme, resolveTheme } from "../theme";
import { useLibraryAuthor } from "./folderTree";
import { Library } from "./Library";
import { menuStore, useMenuOpen } from "./menu";
import { sidebarStore, useRailDrawn, useSidebarRail } from "./sidebarRail";
// shell.css first: the column rules below override its defaults
import "./shell.css";
import "./sidebar.css";

const toggleTheme = () => applyTheme(resolveTheme(readTheme()) === "dark" ? "light" : "dark");

/** Левая колонка на всех экранах: запись, карта, хранитель, библиотека, профиль; прокручивается только дерево. На компьютере сворачивается
 * до полосы иконок (подсказка — data-tip), в узком окне открывается кнопкой «Меню» над содержимым. */
export function Sidebar({ chatOpen, onChat }: { chatOpen: boolean; onChat: () => void }) {
  const { t } = useTranslation();
  const rail = useSidebarRail();
  const railDrawn = useRailDrawn();
  const open = useMenuOpen();
  const mapEnabled = useCorePlugin("map.home");
  const location = useRouterState({ select: (s) => s.location });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the narrow disclosure closes on every navigation
  useEffect(() => menuStore.set(false), [location.href]);
  const home = location.pathname === "/";
  const onMap = home && mapEnabled && showsMap(location.search as Parameters<typeof showsMap>[0]);
  const capturing = home && !showsMap(location.search as Parameters<typeof showsMap>[0]);
  const base = useQuery(q.base());
  const session = useQuery(q.session());
  const badge = useQuery({
    queryKey: ["dialogue-badge", session.data?.base, session.data?.agent, auth.generation()],
    enabled: session.data?.owner === true,
    queryFn: async () => data(await api.GET("/catalyst/dialogue/badge")),
    retry: false,
    refetchInterval: 10000,
  });
  // «Новое»: непрочитанное по всем кристаллам (у командного — из последнего обмена) и сообщение об обновлении
  const crystalList = useQuery(q.crystals());
  const told = useRightsNotice() ? 1 : 0;
  const unread = (crystalList.data?.crystals ?? []).reduce((n, c) => n + (c.unread ?? 0), told);
  const { name } = useProfileName();
  const initial = Array.from(name)[0]?.toLocaleUpperCase();
  const profile = name ? `${name}, ${t("settings.profile")}` : t("settings.profile");
  const label = (text: string) => ({ "aria-label": text, "data-tip": text });
  // a team server: Catalyst is off for everyone, writing for a reader (Session.off)
  const off = useOff();
  // «Документы» (lit-6): the person's own base only; a team server and its readers have no such page
  const own = !!session.data?.owner && !session.data?.role;
  return (
    <nav
      id="sidebar"
      className="sidebar"
      tabIndex={-1}
      aria-label={t("nav.sections")}
      data-open={open || undefined}
      data-rail={rail || undefined}
    >
      <div className="sidebar__top">
        <button
          type="button"
          className="iconbtn sidebar__toggle"
          aria-expanded={!rail}
          {...label(t(rail ? "nav.expand" : "nav.collapse"))}
          onClick={sidebarStore.toggle}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      <div className="sidebar__content">
        <ul className="sidebar__main">
          {!off.has("write") && (
            <li>
              <Link
                to="/"
                search={{}}
                activeOptions={{ exact: true }}
                aria-current={capturing ? "page" : undefined}
                {...label(t("nav.capture"))}
              >
                <Icon name="pencil" />
                <span className="sidebar__label">{t("nav.capture")}</span>
              </Link>
            </li>
          )}
          {mapEnabled && (
            <li>
              <Link
                to="/"
                search={{ view: "map" }}
                activeOptions={{ exact: true }}
                aria-current={onMap ? "page" : undefined}
                {...label(t("map.name"))}
              >
                <Icon name="mapNodes" />
                <span className="sidebar__label">{t("map.name")}</span>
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
                <Icon name="chat" />
                <span className="sidebar__label">{t("chat.title")}</span>
                {session.data?.owner && !badge.error && !!badge.data?.count && (
                  <span role="status" aria-label={t("dialogue.badge", { count: badge.data.count })}>
                    {badge.data.count}
                  </span>
                )}
              </button>
            </li>
          )}
          <li>
            <Link
              to="/news"
              className="sidebar__news"
              aria-label={
                unread ? `${t("nav.news")}, ${t("teamwork.news.unread", { count: unread })}` : t("nav.news")
              }
              data-tip={t("nav.news")}
            >
              <Icon name="bell" />
              <span className="sidebar__label">{t("nav.news")}</span>
              {unread > 0 && (
                <span className="n sidebar__news-n" aria-hidden="true">
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </Link>
          </li>
          {/* the desktop column: the list of changes (with the undo of an agent's batch); narrow windows have it
              in the list below */}
          <li className="sidebar__changes">
            <Link to="/changes" {...label(t("nav.changes"))}>
              <Icon name="history" />
              <span className="sidebar__label">{t("nav.changes")}</span>
            </Link>
          </li>
          {own && (
            <li>
              <Link to="/documents" {...label(t("nav.documents"))}>
                <Icon name="file" />
                <span className="sidebar__label">{t("nav.documents")}</span>
              </Link>
            </li>
          )}
          <li className="sidebar__library-rail">
            <Link to="/records" activeOptions={{ exact: true }} {...label(t("nav.library"))}>
              <Icon name="folder" />
              <span className="sidebar__label">{t("nav.library")}</span>
            </Link>
          </li>
        </ul>
        <Library />
        {/* narrow windows only: what the desktop keeps in the bar and on hotkeys */}
        <ul className="sep sidebar__sections show-s">
          <li>
            <Link to="/review">
              <Icon name="check" />
              <span>{t("nav.review")}</span>
              <span className="n">{base.data?.review_open || ""}</span>
            </Link>
          </li>
          <li>
            <Link to="/changes">
              <Icon name="history" />
              <span>{t("nav.changes")}</span>
            </Link>
          </li>
          <li>
            <button type="button" className="frow-btn" onClick={toggleTheme}>
              <Icon name="theme" />
              <span>{t("nav.theme")}</span>
            </button>
          </li>
        </ul>
      </div>
      <div className="sidebar__foot">
        {/* the tab order is the drawn order: profile, then the filter at the row's right end; collapsed, the filter
            stands above the profile */}
        {(railDrawn ? ["author", "profile"] : ["profile", "author"]).map((part) =>
          part === "author" ? (
            <AuthorFilter key="author" />
          ) : (
            <button
              key="profile"
              className="profile-link"
              type="button"
              aria-label={profile}
              data-tip={name || t("settings.profile")}
              onClick={() => settingsWindow.open()}
            >
              <span className="profile-initial" aria-hidden="true" data-initial={initial}>
                {!initial && <Icon name="user" />}
              </span>
              <span className="sidebar__label">{name || t("settings.profile")}</span>
              <Icon name="chev" />
            </button>
          ),
        )}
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

/** The library's author filter at the right end of the profile row: an icon button, its menu opens upwards. */
export function AuthorFilter() {
  const [author, setAuthor] = useLibraryAuthor();
  return (
    <ScopeSelect
      icon
      className="sidebar__author"
      value={author}
      onChange={(v) => setAuthor(v === "ai" ? "all" : v)}
    />
  );
}
