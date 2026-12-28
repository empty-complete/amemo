import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { api, data } from "../../api/client";
import { useMenuOpen } from "../../app/shell/menu";
import { desktop } from "../../ui/desktop";
import { useConnections } from "../chat/api";
import { Keeper } from "./Keeper";
import { useUsage } from "./limits";
import { NewMember } from "./NewMember";
import { type Part, toKeeper } from "./SmallWindow";
import { Trouble } from "./Trouble";
import { Usage } from "./Usage";
import "./statusbar.css";

function watchWidth(update: () => void) {
  const observer = new ResizeObserver(update);
  observer.observe(document.documentElement);
  window.addEventListener("resize", update);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", update);
  };
}

const widthInRem = () =>
  window.innerWidth / (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

/** The answers to the own requests for access. Only this reading lets the service ask the far server (at most every 5
 * minutes); the answer itself stands in «Новое». */
function useAskAnswers(enabled: boolean) {
  useQuery({
    queryKey: ["asks"],
    queryFn: async () => data(await api.GET("/asks")).asks,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    retry: false,
    enabled,
  });
}

function Bar({ onChat, local, owner }: { onChat: () => void; local: boolean; owner: boolean }) {
  const width = useSyncExternalStore(watchWidth, widthInRem);
  const phone = width <= 44 && !desktop();
  const menu = useMenuOpen();
  const limits = useUsage();
  useAskAnswers(owner);
  const [open, show] = useState<Part | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setSlot(phone ? document.getElementById("status-keeper") : null);
  }, [phone]);
  useLayoutEffect(() => {
    if (open !== "usage" || limits.shown.length) return;
    show(null);
    toKeeper();
  }, [limits.shown.length, open]);
  const place = { open, show, phone };
  const keeper = <Keeper place={place} limits={limits} onChat={onChat} />;
  const trouble = owner && (
    <>
      <NewMember />
      <Trouble place={place} local={local} />
    </>
  );
  if (phone)
    return (
      <>
        {!menu && (slot ? createPortal(keeper, slot) : keeper)}
        {trouble}
      </>
    );
  return (
    <footer className="keeper-status sbar" data-tiny={width <= 44 || undefined}>
      {owner && <Usage limits={limits} place={place} width={width} />}
      {keeper}
      {trouble}
    </footer>
  );
}

export function StatusBar({ onChat }: { onChat: () => void }) {
  const { owner, session, query } = useConnections();
  const s = session.data;
  if (s && (s.role || s.off?.includes("catalyst") || !s.agent.startsWith("person:"))) return null;
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  // During a retry keep the failed session mounted. Remounting would start another request.
  const failed = session.isError || (!s && session.errorUpdateCount > 0);
  if (!owner && !failed && !paused) return null;
  return <Bar onChat={onChat} local={!!s?.local} owner={owner} />;
}
