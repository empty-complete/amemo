import { useQuery } from "@tanstack/react-query";
import { createRootRoute, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuthNeeded } from "../api/auth";
import { q } from "../api/queries";
import { corner, rewritten, useCorner } from "../app/shell/corner";
import { menuStore, useMenuOpen } from "../app/shell/menu";
import { panelOut } from "../app/shell/panelOut";
import { Sidebar } from "../app/shell/Sidebar";
import { SignIn } from "../app/shell/SignIn";
import { useSidebarRail } from "../app/shell/sidebarRail";
import { TopBar } from "../app/shell/TopBar";
import { inApp } from "../app/shell/WindowControls";
import { useRem, useWidth, widthNow } from "../app/shell/width";
import { useShownTab } from "../app/tabs/memory";
import { tabs } from "../app/tabs/store";
import { DefaultNames } from "../features/crystals/DefaultNames";
import { DocsNotice } from "../features/documents/Notice";
import { DeliverDrafts } from "../features/drafts/DeliverDrafts";
import { FindLazy } from "../features/find/FindLazy";
import { personPage, usePersonPage } from "../features/people/store";
import { useSettingsWindow } from "../features/settings/store";
import { StatusBar } from "../features/statusbar/StatusBar";
import { useOff } from "../features/team/off";
import { OfferedConnect } from "../features/team/offer";
import { ReloadBanner } from "../features/updates/ReloadBanner";
import { UndoToasts } from "../features/write/UndoToast";
import { ColumnGrip } from "../ui/ColumnGrip";
import { OpenPanel } from "../ui/FoldPanel";
import { Leaving } from "../ui/Leaving";
import "../app/shell/shell.css";

const TalkPanel = lazy(() => import("../features/talk/TalkPanel"));

/** What goes on with the questions while the panel is folded. */
const TalkWatch = lazy(() => import("../features/talk/Watch"));

const SettingsWindow = lazy(() => import("../features/settings/SettingsWindow"));

/** Beside the first page, not before it: what an editor needs comes with it. */
const Sessions = lazy(() => import("../features/write/Sessions"));

/** Окно настроек грузится, только когда его открыли. A place asked for by the address waits while nobody has come in:
 * a window over the sign-in would not let its button be pressed. A window that was open when the access went stays, with
 * what is typed in it. */
function SettingsLazy() {
  const open = useSettingsWindow();
  const session = useQuery(q.session());
  const waits = useAuthNeeded() && !session.data;
  return (
    <Leaving>
      {open != null && !waits && (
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

/** The edge of Catalyst's panel. Until a person drags it, a window that is not wide gives it less. */
function ChatGrip() {
  const { t } = useTranslation();
  const initial = useRem() <= 75 ? 320 : 400;
  return (
    <ColumnGrip
      key={initial}
      name="--keeper-w"
      label={t("chat.width")}
      min={300}
      max={720}
      initial={initial}
      side="left"
    />
  );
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
  /** The panel was opened by a press: it takes the cursor. */
  const [pressed, setPressed] = useState(false);
  const router = useRouter();
  const rail = useSidebarRail();
  const off = useOff();
  const tab = useShownTab();
  const width = useWidth();
  const narrow = width !== "wide";
  const column = useMenuOpen() && narrow;
  // the page of the open tab; in a narrow window a button stands for the strip, and there is no tab to name
  const panel = inApp && !narrow && { role: "tabpanel", id: "page", "aria-labelledby": `tab-${tab}` };
  // on a phone each of the two panels is a page of its own; elsewhere they have one place at the right
  const beside = width !== "slim";
  const { stands, last, offer } = useCorner();
  useLayoutEffect(() => {
    if (!chatOpen || !beside) return;
    corner.stand("talk");
    return () => corner.leave("talk");
  }, [chatOpen, beside]);
  useLayoutEffect(() => {
    if (stands === "page" && beside) setChatOpen(false);
  }, [stands, beside]);
  const talks = !off.has("catalyst");
  const chatEntry = useRef<string>(undefined);
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        if (widthNow() === "wide") return;
        // Back can arrive while the record is still loading. In that case the
        // last resolved URL is already the map, but the chat needs restoring.
        if (chatEntry.current && toLocation.state.__TSR_key === chatEntry.current) {
          setPressed(false);
          setChatOpen(true);
        } else if (fromLocation?.href !== toLocation.href && !rewritten(fromLocation, toLocation))
          setChatOpen(false);
      }),
    [router],
  );
  const opener = useRef<HTMLElement | null>(null);
  function openChat() {
    if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    menuStore.set(false);
    setPressed(true);
    setChatOpen(true);
  }
  useEffect(() => {
    const open = () => {
      menuStore.set(false);
      setChatOpen(true);
    };
    window.addEventListener("amemo:dialogue-context", open);
    return () => window.removeEventListener("amemo:dialogue-context", open);
  }, []);
  // in a narrow window the column comes over the page in the place of the panel
  useEffect(() => {
    if (!column) return;
    chatEntry.current = undefined;
    setChatOpen(false);
  }, [column]);
  // on a phone the panel is the whole screen, over the head and the status bar too
  const whole = chatOpen && width === "slim";
  useEffect(() => {
    if (!whole) return;
    const rest = [...document.querySelectorAll<HTMLElement>(".bar, .keeper-status")];
    for (const el of rest) el.inert = true;
    return () => {
      for (const el of rest) el.inert = false;
    };
  }, [whole]);
  const aside = useRef<HTMLElement>(null);
  function closeChat() {
    chatEntry.current = undefined;
    panelOut(aside.current);
    setChatOpen(false);
    requestAnimationFrame(() => {
      // the closed column of a narrow window keeps its place, but nothing in it is seen
      const seen = (el: HTMLElement | null) =>
        !!el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
      const one = (name: string) => document.querySelector<HTMLElement>(name);
      // the same button in the corner of the sheet; on a phone he himself in the head
      const ways = [one(".leaf__panel"), one("#status-keeper button"), opener.current];
      [...ways, one(".sidebar__keeper"), one(".bar__menu")].find(seen)?.focus();
    });
  }
  return (
    <div className="shell" data-sidebar={rail ? "rail" : undefined}>
      <button type="button" className="skip" onClick={() => document.getElementById("main")?.focus()}>
        {t("nav.skip")}
      </button>
      <TopBar />
      <div className="body" data-chat={chatOpen ? "side" : undefined}>
        <Sidebar chatOpen={chatOpen} onChat={() => (chatOpen ? closeChat() : openChat())} />
        {/* a press beside the narrow column or the panel; the keyboard has Esc and their own buttons */}
        <button
          type="button"
          className="veil"
          tabIndex={-1}
          aria-hidden="true"
          // the focus stays where it is, and goes back from there
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (column ? menuStore.set(false) : closeChat())}
        />
        {/* one sheet: the page, and Catalyst's panel when it is open */}
        <div className="leaf" inert={column}>
          <main className="main" id="main" tabIndex={-1} inert={narrow && chatOpen}>
            <div className="main__in" {...panel}>
              <DocsNotice />
              {/* another tab is another page, also when both show the same kind of page */}
              <Outlet key={tab} />
            </div>
          </main>
          {chatOpen && (
            <aside
              ref={aside}
              id="agent-chat-panel"
              className="agent-chat-panel"
              aria-label={t("chat.title")}
              onClickCapture={(event) => {
                // Touch and keyboard navigation may move focus before the router
                // fires. Save the actual originating entry while it is still active.
                const link = event.target instanceof Element && event.target.closest("a[href]");
                if (!link || link.hasAttribute("download") || link.getAttribute("target") === "_blank")
                  return;
                if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
                  chatEntry.current = router.state.location.state.__TSR_key;
              }}
            >
              <ChatGrip />
              <Suspense fallback={null}>
                <TalkPanel onClose={closeChat} pressed={pressed} />
              </Suspense>
            </aside>
          )}
          {/* folded, the button of the panel stays in its corner: it brings back the one that stood last */}
          {!chatOpen && beside && offer && (last === "page" || !talks) ? (
            <OpenPanel name={offer.name} onPress={offer.open} />
          ) : (
            !chatOpen && beside && talks && <OpenPanel name={t("chat.title")} onPress={openChat} />
          )}
        </div>
      </div>
      <StatusBar onChat={openChat} />
      <UndoToasts>
        <ReloadBanner />
      </UndoToasts>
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
      <Suspense fallback={null}>
        <TalkWatch />
      </Suspense>
      <SignIn />
    </div>
  );
}
