import { createRootRoute, Outlet, useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { menuStore } from "../app/shell/menu";
import { Sidebar } from "../app/shell/Sidebar";
import { SignIn } from "../app/shell/SignIn";
import { useSidebarRail } from "../app/shell/sidebarRail";
import { TopBar } from "../app/shell/TopBar";
import { AgentStatusBar } from "../features/chat/AgentStatusBar";
import { useKindsOpen } from "../features/kinds/store";
import { useSettingsWindow } from "../features/settings/store";
import { ReloadBanner } from "../features/updates/ReloadBanner";
import { UndoToasts } from "../features/write/UndoToast";
import { ColumnGrip } from "../ui/ColumnGrip";
import "../app/shell/shell.css";

const AgentChat = lazy(() => import("../features/chat/AgentChat").then((m) => ({ default: m.AgentChat })));

const KindDrawer = lazy(() =>
  import("../features/kinds/KindDrawer").then((m) => ({ default: m.KindDrawer })),
);

const SettingsWindow = lazy(() => import("../features/settings/SettingsWindow"));

/** Окно настроек грузится, только когда его открыли. */
function SettingsLazy() {
  const open = useSettingsWindow();
  return open != null ? (
    <Suspense fallback={null}>
      <SettingsWindow />
    </Suspense>
  ) : null;
}

/** Конструктор видов грузится, только когда его открыли. */
function KindsLazy() {
  const open = useKindsOpen();
  return open ? (
    <Suspense fallback={null}>
      <KindDrawer />
    </Suspense>
  ) : null;
}

export const Route = createRootRoute({
  component: function Shell() {
    const { t } = useTranslation();
    const [chatOpen, setChatOpen] = useState(false);
    const router = useRouter();
    const rail = useSidebarRail();
    const chatEntry = useRef<string>(undefined);
    useEffect(
      () =>
        router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
          if (!window.matchMedia("(max-width: 60rem)").matches || fromLocation?.href === toLocation.href)
            return;
          if (chatOpen && document.activeElement?.closest("#agent-chat-panel"))
            chatEntry.current = fromLocation?.state.__TSR_key;
          setChatOpen(!!chatEntry.current && toLocation.state.__TSR_key === chatEntry.current);
        }),
      [chatOpen, router],
    );
    const opener = useRef<HTMLElement | null>(null);
    function openChat() {
      if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
      menuStore.set(false);
      setChatOpen(true);
    }
    function closeChat() {
      chatEntry.current = undefined;
      setChatOpen(false);
      requestAnimationFrame(() =>
        (opener.current?.isConnected && opener.current.getClientRects().length
          ? opener.current
          : [...document.querySelectorAll<HTMLElement>(".sidebar__keeper, .bar__menu")].find(
              (el) => el.getClientRects().length,
            )
        )?.focus(),
      );
    }
    return (
      <div className="shell" data-sidebar={rail ? "rail" : undefined}>
        <TopBar
          onMenu={() => {
            chatEntry.current = undefined;
            setChatOpen(false);
          }}
        />
        <ReloadBanner />
        <div className="body" data-chat={chatOpen || undefined}>
          <Sidebar chatOpen={chatOpen} onChat={() => (chatOpen ? closeChat() : openChat())} />
          <main className="main" id="main">
            <div className="main__in">
              <Outlet />
            </div>
          </main>
          {chatOpen && (
            <aside id="agent-chat-panel" className="agent-chat-panel" aria-label={t("chat.title")}>
              <ColumnGrip
                name="--keeper-w"
                label={t("chat.width")}
                min={300}
                max={720}
                initial={400}
                side="left"
                className="keepergrip"
              />
              <Suspense fallback={null}>
                <AgentChat onClose={closeChat} />
              </Suspense>
            </aside>
          )}
        </div>
        <AgentStatusBar />
        <UndoToasts />
        <KindsLazy />
        <SettingsLazy />
        <SignIn />
      </div>
    );
  },
});
