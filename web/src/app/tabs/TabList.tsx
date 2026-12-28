import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { MOD_KEY } from "../../ui/platform";
import { atButton, FrameMenu, type MenuPlace, type MenuRow, type MenuRows } from "../shell/FrameMenu";
import { closeTab, newTab, reopenTab } from "./deeds";
import { isHome, tabs, useTabs } from "./store";
import { useTroubled } from "./troubled";

/** The rows every menu with tabs has: a new one, and the last closed one back. */
export function useTabRows(): MenuRow[] {
  const { t } = useTranslation();
  const fresh = {
    id: "new",
    label: t("menu.new_tab"),
    keys: `${MOD_KEY} T`,
    shortcut: "Control+T Meta+T",
    run: newTab,
  };
  const back = {
    id: "reopen",
    label: t("menu.reopen"),
    keys: `${MOD_KEY} Shift T`,
    shortcut: "Control+Shift+T Meta+Shift+T",
    run: reopenTab,
  };
  return useTabs().closed.length ? [fresh, back] : [fresh];
}

/** A button and the list of all tabs under it: «⌄» of a full strip, and what stands for the strip in a narrow window. */
export function TabList({
  className,
  label,
  tip,
  children,
}: {
  className: string;
  label: string;
  /** What the hint says; «» — the name inside, when it is cut. */
  tip: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { tabs: all, front } = useTabs();
  const troubled = useTroubled();
  const [place, setPlace] = useState<MenuPlace | null>(null);
  const alone = all.length === 1 && all.every(isHome);
  const rows: MenuRows = [
    ...all.map((tab) => ({
      id: tab.id,
      label: tab.name ?? t("region.loading"),
      mark: troubled(tab) ? ("alert" as const) : (tab.mark ?? ("file" as const)),
      current: tab.id === front,
      close: alone ? undefined : () => closeTab(tab.id),
      run: () => tabs.show(tab.id),
    })),
    "-",
    ...useTabRows(),
  ];
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={label}
        data-tip={tip}
        aria-haspopup="menu"
        aria-expanded={!!place}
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
        {children}
      </button>
      <FrameMenu
        place={place}
        label={t("tabs.title")}
        rows={rows}
        onClose={() => setPlace(null)}
        className="fmenu--tabs"
      />
    </>
  );
}
