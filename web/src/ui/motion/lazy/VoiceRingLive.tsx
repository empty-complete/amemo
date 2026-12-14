import { VoiceRing } from "voice-ring";

export default function VoiceRingLive({
  size,
  state,
  level,
  still,
  dark,
}: {
  size: number;
  state: "listening" | "speaking" | "processing";
  level: () => number;
  still: boolean;
  dark: boolean;
}) {
  return (
    <VoiceRing
      type="mono"
      size={size}
      state={state}
      level={level}
      theme={dark ? "dark" : "light"}
      idle={0}
      paused={still}
      aria-hidden="true"
    />
  );
}
