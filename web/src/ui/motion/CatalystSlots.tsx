// Catalyst's face and waiting mark as three self-contained slots for the chat panel: the panel only places them.
import { useIsMutating } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { type AvatarState, CatalystAvatar } from "./CatalystAvatar";
import { useLiveAfterChange } from "./effects";
import { ThinkingMark, type ThinkingWhat } from "./ThinkingMark";
import "./motion.css";

/** The orb's state for each task Catalyst is asked to do. */
const THINKING: Record<string, ThinkingWhat> = {
  ask: "searching",
  statistics: "solving",
  organize: "connecting",
};
const BUSY = new Set(["working", "searching", "organizing", "statistics", "reviewing"]);
const SLEEP_AFTER = 10 * 60_000;

/** Panel head: working while Catalyst works, sleeping after a long idle, else looking; still unless it changed. */
export function CatalystHeadAvatar({
  scope,
  activity,
}: {
  scope: readonly unknown[];
  activity?: string | null;
}) {
  const sending = useIsMutating({ mutationKey: ["keeper-work", ...scope] }) > 0;
  const working = sending || BUSY.has(activity ?? "");
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    setAsleep(false);
    if (working) return;
    const timer = window.setTimeout(() => setAsleep(true), SLEEP_AFTER);
    return () => clearTimeout(timer);
  }, [working]);
  const state: AvatarState = working ? "working" : asleep ? "sleeping" : "default";
  const live = useLiveAfterChange(state, 4000);
  return <CatalystAvatar size={32} state={state} live={state === "working" || live} />;
}

/** An answer of Catalyst with its still avatar to the left (frame D-04). */
export function CatalystReply({ children }: { children: ReactNode }) {
  return (
    <div className="fx-reply">
      <CatalystAvatar state="default" live={false} />
      <div className="fx-reply__body">{children}</div>
    </div>
  );
}

/** In the place of the coming answer: the working avatar and the waiting mark; the label is the status text. */
export function CatalystWaiting({ task, label }: { task?: string; label: string }) {
  return (
    <div className="fx-reply fx-reply--waiting">
      <CatalystAvatar state="working" />
      <ThinkingMark what={THINKING[task ?? ""] ?? "working"} label={label} />
    </div>
  );
}
