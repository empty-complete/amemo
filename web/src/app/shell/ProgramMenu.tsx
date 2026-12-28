import { useState } from "react";
import { useTranslation } from "react-i18next";
import { settingsWindow } from "../../features/settings/store";
import { useOff } from "../../features/team/off";
import { useUpdates } from "../../features/updates/updates";
import { placeStore } from "../../features/write/place";
import { Icon } from "../../ui/icons";
import { useDarkTheme } from "../../ui/motion/effects";
import { MOD_KEY } from "../../ui/platform";
import { quit } from "../quit";
import { useTabRows } from "../tabs/TabList";
import { toggleTheme } from "../theme";
import { useZoom, zoom } from "../zoom";
import { atButton, FrameMenu, type MenuPlace, type MenuRow, type MenuRows } from "./FrameMenu";
import { inApp } from "./WindowControls";

/** The key of a row as a reader is told of it: Ctrl or ⌘. */
const both = (key: string) => `Control+${key} Meta+${key}`;

/** «…» of the head: what belongs to the whole program. A browser has its own tabs, zoom and way out. */
export function ProgramMenu() {
  const { t, i18n } = useTranslation();
  const [place, setPlace] = useState<MenuPlace | null>(null);
  const dark = useDarkTheme();
  const size = useZoom();
  const writes = !useOff().has("write");
  const updates = useUpdates().data;
  const out = updates?.state === "available" ? updates.latest?.version : undefined;

  const deeds: MenuRow[] = writes
    ? [
        {
          id: "record",
          label: t("menu.new_record"),
          keys: "N",
          shortcut: "N",
          run: () => placeStore.openQuick(),
        },
      ]
    : [];
  const pages = useTabRows();
  const sizes: MenuRow[] = [
    {
      id: "bigger",
      label: t("menu.bigger"),
      keys: `${MOD_KEY} +`,
      shortcut: both("Plus"),
      stays: true,
      run: () => zoom.step(1),
    },
    {
      id: "smaller",
      label: t("menu.smaller"),
      keys: `${MOD_KEY} −`,
      shortcut: both("Minus"),
      stays: true,
      run: () => zoom.step(-1),
    },
    {
      id: "actual",
      label: t("menu.actual"),
      meta: size === 100 ? undefined : (size / 100).toLocaleString(i18n.language, { style: "percent" }),
      keys: `${MOD_KEY} 0`,
      shortcut: both("0"),
      off: size === 100,
      stays: true,
      run: zoom.reset,
    },
  ];
  const own: MenuRow[] = [
    {
      id: "settings",
      label: t("menu.settings"),
      keys: `${MOD_KEY} ,`,
      shortcut: both("Comma"),
      run: () => settingsWindow.open(),
    },
    { id: "keys", label: t("menu.keys"), run: () => settingsWindow.open("general/keys") },
  ];
  // a team server is brought up to date by the one who runs it: there the service says nothing of updates
  if (updates)
    own.push({
      id: "updates",
      label: t("menu.updates"),
      meta: out ? t("menu.update_out", { version: out }) : updates.current,
      run: () => settingsWindow.open("updates"),
    });
  const look: MenuRow = { id: "dark", label: t("menu.dark"), checked: dark, run: toggleTheme };
  const away: MenuRow = { id: "quit", label: t("menu.quit"), run: () => void quit() };
  const rows: MenuRows = inApp
    ? [...deeds, ...pages, "-", ...sizes, look, "-", ...own, "-", away]
    : [...deeds, look, ...own];

  return (
    <>
      <button
        type="button"
        className="iconbtn bar__dots"
        aria-label={t("nav.menu")}
        data-tip={t("nav.menu")}
        aria-haspopup="menu"
        aria-expanded={!!place}
        aria-keyshortcuts={inApp ? "F10" : undefined}
        // F10 presses it too, also while its menu is open (keys.ts)
        onClick={(e) => {
          const at = atButton(e);
          setPlace((now) => (now ? null : at));
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" || place) return;
          e.preventDefault();
          setPlace({ el: e.currentTarget, byKey: true });
        }}
      >
        <Icon name="more" />
      </button>
      <FrameMenu
        place={place}
        label={t("nav.menu")}
        rows={rows}
        onClose={() => setPlace(null)}
        className="fmenu--whole"
      />
    </>
  );
}
