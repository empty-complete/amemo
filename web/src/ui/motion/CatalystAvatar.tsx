import { lazy } from "react";
import { EffectBoundary } from "./EffectBoundary";
import { effectsStill, hasCanvas2D, useDarkTheme, useEffectsLevel, useWindowVisible } from "./effects";
import "./motion.css";

const BotAvatarLive = lazy(() => import("./lazy/BotAvatarLive"));

export type AvatarState = "default" | "working" | "sleeping";

/**
 * Catalyst's face (frame D-04): one `bot-avatars` figure. It moves only while `live` (working, or a few seconds
 * after a change); otherwise it holds the still pose of its state, so nothing runs while Catalyst is idle.
 * Decorative: the state is said in text elsewhere (status line, waiting mark).
 */
export function CatalystAvatar({
  size = 24,
  state,
  live = state === "working",
}: {
  size?: 24 | 32;
  state: AvatarState;
  live?: boolean;
}) {
  const level = useEffectsLevel();
  const visible = useWindowVisible();
  const dark = useDarkTheme();
  const still = <span className="fx-avatar__still" data-state={state} />;
  return (
    <span
      className="fx-avatar"
      aria-hidden="true"
      data-state={state}
      style={{ "--fx-avatar": `${size}px` } as React.CSSProperties}
    >
      {level === "off" || !visible || !hasCanvas2D() ? (
        still
      ) : (
        <EffectBoundary fallback={still}>
          <BotAvatarLive size={size} state={state} still={!live || effectsStill()} dark={dark} />
        </EffectBoundary>
      )}
    </span>
  );
}
