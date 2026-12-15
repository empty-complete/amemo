import { lazy } from "react";
import { EffectBoundary } from "./EffectBoundary";
import { effectsStill, hasCanvas2D, useDarkTheme, useEffectsLevel, useWindowVisible } from "./effects";
import "./motion.css";

const ThinkingOrbLive = lazy(() => import("./lazy/ThinkingOrbLive"));

/** What Catalyst is doing, when the app knows it. Each is one of the orb's states. */
export type ThinkingWhat = "searching" | "composing" | "solving" | "connecting" | "working";

/**
 * Catalyst's waiting mark (frame D-04): `thinking-orbs` at 32 px in the place of the coming answer. The text is
 * always there for assistive technology; with effects off it is shown instead of the orb, as before.
 */
export function ThinkingMark({ what, label }: { what: ThinkingWhat; label: string }) {
  const level = useEffectsLevel();
  const visible = useWindowVisible();
  const dark = useDarkTheme();
  const text = (
    <span role="status" className="fx-thinking__text">
      {label}
    </span>
  );
  if (level === "off" || !visible || !hasCanvas2D())
    return (
      <span className="fx-thinking" data-fx="text">
        {text}
      </span>
    );
  return (
    <span className="fx-thinking" data-fx="orb" data-state={what}>
      <span className="fx-orb" aria-hidden="true">
        <EffectBoundary
          resetKey={what}
          fallback={
            <span className="fx-dots">
              <i />
              <i />
              <i />
            </span>
          }
        >
          <ThinkingOrbLive state={what} still={effectsStill()} dark={dark} />
        </EffectBoundary>
      </span>
      <span role="status" className="sr-only">
        {label}
      </span>
    </span>
  );
}
