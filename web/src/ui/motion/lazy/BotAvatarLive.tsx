import { BotAvatar } from "bot-avatars";

/** Catalyst's one figure: a calm, plain body with eyes only; no fur, no accessories. */
export default function BotAvatarLive({
  size,
  state,
  still,
  dark,
}: {
  size: number;
  state: "default" | "working" | "sleeping";
  still: boolean;
  dark: boolean;
}) {
  return (
    <BotAvatar
      type="pebble"
      face="eyes"
      shading="smooth"
      color={dark ? "#8f988c" : "#b9c2b5"}
      saturation={0.6}
      size={size}
      state={state}
      paused={still}
      seed={7}
      theme={dark ? "dark" : "light"}
      aria-hidden="true"
    />
  );
}
