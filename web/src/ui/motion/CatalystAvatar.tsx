import { CatalystCrystal } from "../crystal/CatalystCrystal";
import { CrystalEnv } from "../crystal/effects";
import type { CrystalState } from "../crystal/state";
import "./motion.css";

export type AvatarState = "default" | "working" | "sleeping";

const STATE: Record<AvatarState, CrystalState> = {
  default: "idle",
  working: "thinking",
  sleeping: "sleeping",
};

/**
 * Catalyst's face: one place in the panel head (32 px) and beside its answers (24 px) — Catalyst's own crystal
 * (ui/crystal). In the head it follows Catalyst itself (thinking, done, error, asleep…); beside answers it holds
 * still, so a long conversation does not move; in the waiting mark it thinks. Decorative: the state is said in text
 * elsewhere (status line, waiting mark).
 */
export function CatalystAvatar({ size = 24, state }: { size?: 24 | 32; state: AvatarState }) {
  const crystal =
    size === 32 ? (
      <CatalystCrystal size={32} decorative />
    ) : (
      <CatalystCrystal state={STATE[state]} size={24} decorative />
    );
  return (
    <span
      className="fx-avatar"
      aria-hidden="true"
      data-state={state}
      style={{ "--fx-avatar": `${size}px` } as React.CSSProperties}
    >
      {size === 24 && state === "default" ? (
        <CrystalEnv.Provider value={{ motion: "off" }}>{crystal}</CrystalEnv.Provider>
      ) : (
        crystal
      )}
    </span>
  );
}
