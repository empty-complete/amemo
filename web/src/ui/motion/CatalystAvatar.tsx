import { Icon } from "../icons";
import "./motion.css";

export type AvatarState = "default" | "working" | "sleeping";

/**
 * Catalyst's face: one place in the panel head (32 px) and beside its answers (24 px). Today it is the app's
 * crystal glyph, still, in the text colour; Catalyst's own crystal replaces this component alone. `state` says
 * what Catalyst is doing (working, idle, sleeping after a long idle) for that figure to show. Decorative: the
 * state is said in text elsewhere (status line, waiting mark).
 */
export function CatalystAvatar({ size = 24, state }: { size?: 24 | 32; state: AvatarState }) {
  return (
    <span
      className="fx-avatar"
      aria-hidden="true"
      data-state={state}
      style={{ "--fx-avatar": `${size}px` } as React.CSSProperties}
    >
      <Icon name="crystal" size={size === 32 ? 20 : 16} />
    </span>
  );
}
