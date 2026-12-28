import { useQuery } from "@tanstack/react-query";
import { createRootRoute, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../api/queries";
import { menuStore } from "../app/shell/menu";
import { Sidebar } from "../app/shell/Sidebar";
import { SignIn } from "../app/shell/SignIn";
import { useSidebarRail } from "../app/shell/sidebarRail";
import { TopBar } from "../app/shell/TopBar";
import { useShownTab } from "../app/tabs/memory";
import { tabs } from "../app/tabs/store";
import { DefaultNames } from "../features/crystals/DefaultNames";
import { DocsNotice } from "../features/documents/Notice";
import { DeliverDrafts } from "../features/drafts/DeliverDrafts";
import { FindLazy } from "../features/find/FindLazy";
import { personPage, usePersonPage } from "../features/people/store";
import { useSettingsWindow } from "../features/settings/store";
import { StatusBar } from "../features/statusbar/StatusBar";
import { OfferedConnect } from "../features/team/offer";
import { ReloadBanner } from "../features/updates/ReloadBanner";
import { UndoToasts } from "../features/write/UndoToast";
import { ColumnGrip } from "../ui/ColumnGrip";
import { Leaving } from "../ui/Leaving";
import "../app/shell/shell.css";

const AgentChat = lazy(() => import("../features/chat/AgentChat").then((m) => ({ default: m.AgentChat })));

const SettingsWindow = lazy(() => import("../features/settings/SettingsWindow"));

/** Beside the first page, not before it: what an editor needs comes with it. */
const Sessions = lazy(() => import("../features/write/Sessions"));

/** Окно настроек грузится, только когда его открыли. */
function SettingsLazy() {
  const open = useSettingsWindow();
  return (
    <Leaving>
      {open != null && (
        <Suspense fallback={null}>
          <SettingsWindow />
        </Suspense>
      )}
    </Leaving>
  );
}

const PersonPage = lazy(() => import("../features/people/PersonPage"));

/** The page of one person (net-4) loads only when a name was pressed; names are pressable only for the person of
 * their own app. */
function PersonLazy() {
  const session = useQuery(q.session());
  const own = !!(session.data?.local && session.data.agent.startsWith("person:") && !session.data.role);
  useEffect(() => personPage.enable(own), [own]);
  const who = usePersonPage();
  return (
    <Leaving>
      {who != null && (
        <Suspense fallback={null}>
          <PersonPage />
        </Suspense>
      )}
    </Leaving>
  );
}

/** The tabs belong to a base and a person: the names in the first answer tell whose they are. */
function TabsOwner() {
  const session = useQuery(q.session());
  const owner = session.data && JSON.stringify([session.data.base, session.data.agent]);
  useEffect(() => {
    if (owner) tabs.belong(owner);
  }, [owner]);
  return null;
}

const BARE = ["/join", "/about"];

export const Route = createRootRoute({
  // страница приглашения (/join) и страница кристалла по ссылке (/about) — без оболочки: её запросы требуют входа,
  // а входа у гостя ещё нет
  component: function Root() {
    const bare = useRouterState({ select: (s) => BARE.includes(s.location.pathname) });
    return bare ? <Outlet /> : <Shell />;
  },
});

function Shell() {
  const { t } = useTranslation();
  const [chatOpen, setChatOpen] = useState(false);
  const [centered, setCentered] = useState(false);
  const router = useRouter();
  const rail = useSidebarRail();
  const tab = useShownTab();
  const chatEntry = useRef<string>(undefined);
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        if (!centered && !window.matchMedia("(max-width: 60rem)").matches) return;
        // Back can arrive while the record is still loading. In that case the
        // last resolved URL is already the map, but the chat needs restoring.
        if (chatEntry.current && toLocation.state.__TSR_key === chatEntry.current) setChatOpen(true);
        else if (fromLocation?.href !== toLocation.href) setChatOpen(false);
      }),
    [centered, router],
  );
  const opener = useRef<HTMLElement | null>(null);
  function openChat() {
    if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    menuStore.set(false);
    setChatOpen(true);
  }
  useEffect(() => {
    const open = () => {
      menuStore.set(false);
      setCentered(false);
      setChatOpen(true);
    };
    window.addEventListener("amemo:dialogue-context", open);
    return () => window.removeEventListener("amemo:dialogue-context", open);
  }, []);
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
      <div className="body" data-chat={chatOpen ? (centered ? "center" : "side") : undefined}>
        <Sidebar chatOpen={chatOpen} onChat={() => (chatOpen ? closeChat() : openChat())} />
        <main className="main" id="main">
          <div className="main__in">
            <DocsNotice />
            {/* another tab is another page, also when both show the same kind of page */}
            <Outlet key={tab} />
          </div>
        </main>
        {chatOpen && (
          <aside
            id="agent-chat-panel"
            className="agent-chat-panel"
            aria-label={t("chat.title")}
            onClickCapture={(event) => {
              // Touch and keyboard navigation may move focus before the router
              // fires. Save the actual originating entry while it is still active.
              const link = event.target instanceof Element && event.target.closest("a[href]");
              if (!link || link.hasAttribute("download") || link.getAttribute("target") === "_blank") return;
              if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
                chatEntry.current = router.state.location.state.__TSR_key;
            }}
          >
            {!centered && (
              <ColumnGrip
                name="--keeper-w"
                label={t("chat.width")}
                min={300}
                max={720}
                initial={400}
                side="left"
              />
            )}
            <Suspense fallback={null}>
              <AgentChat onClose={closeChat} centered={centered} onLayout={() => setCentered(!centered)} />
            </Suspense>
          </aside>
        )}
      </div>
      <StatusBar onChat={openChat} />
      <UndoToasts />
      <SettingsLazy />
      <FindLazy />
      {/* inside the router: the summary of the connect dialog holds router links */}
      <OfferedConnect />
      <PersonLazy />
      <TabsOwner />
      <DefaultNames />
      <DeliverDrafts />
      <Suspense fallback={null}>
        <Sessions />
      </Suspense>
      <SignIn />
    </div>
  );
}
