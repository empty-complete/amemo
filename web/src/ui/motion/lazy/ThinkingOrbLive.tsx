import { type OrbState, ThinkingOrb } from "thinking-orbs";

export default function ThinkingOrbLive({
  state,
  still,
  dark,
}: {
  state: OrbState;
  still: boolean;
  dark: boolean;
}) {
  return (
    <ThinkingOrb state={state} size={32} theme={dark ? "dark" : "light"} paused={still} aria-hidden="true" />
  );
}
