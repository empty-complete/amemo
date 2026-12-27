// The app's disclosure (in place of <details>): a quiet line with a chevron that opens a block under it. React Aria
// Disclosure: a real button with aria-expanded, Enter and Space toggle it. Its motion is in styles/move.css: a fold is
// cut to its height only while it moves, so a focus ring or a tip inside an open one is whole.
import { useEnterAnimation, useExitAnimation } from "@react-aria/utils";
import { type ReactNode, type RefObject, useRef } from "react";
import { Button, Disclosure, DisclosurePanel, Heading } from "react-aria-components";
import { Icon } from "./icons";
import { useHeld } from "./motion/useHeld";
import "./ui.css";

export function Fold({
  summary,
  children,
  defaultOpen,
  open,
  onOpenChange,
  className,
  level = 3,
}: {
  /** What the closed line says. */
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  level?: 2 | 3 | 4;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // a caller that renders the content only while it is open: the panel closes over what it held
  const leaving = useExitAnimation(panel, open ?? true);
  const held = useHeld(children, open ?? true);
  return (
    <Disclosure
      className={className ? `uifold ${className}` : "uifold"}
      defaultExpanded={defaultOpen}
      isExpanded={open}
      onExpandedChange={onOpenChange}
    >
      <Heading level={level} className="uifold__head">
        <Button slot="trigger" className="uifold__trigger">
          <Icon name="chev" size={12} className="uifold__chev" />
          <span className="uifold__summary">{summary}</span>
        </Button>
      </Heading>
      <DisclosurePanel ref={panel} className="uifold__panel">
        {/* the panel changes its height, so it has no padding of its own */}
        <div className="uifold__in">{leaving ? held : children}</div>
      </DisclosurePanel>
    </Disclosure>
  );
}

/** A block under a button that stands elsewhere: the caller's own button says aria-expanded. The block takes a line of
 * its own; it is rendered while it is open and while it leaves, with what it held last. */
export function Unfold({
  open,
  id,
  still,
  children,
}: {
  open: boolean;
  id?: string;
  /** Opened by the page and not by a press: at once. */
  still?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const leaving = useExitAnimation(box, open);
  const held = useHeld(children, open);
  // open from the start: nobody has just pressed anything
  const pressed = useRef(false);
  if (!open) pressed.current = true;
  if (!open && !leaving) return null;
  return (
    <Unfolded box={box} id={id} moves={pressed.current && !still} leaving={leaving}>
      {held}
    </Unfolded>
  );
}

function Unfolded({
  box,
  id,
  moves,
  leaving,
  children,
}: {
  box: RefObject<HTMLDivElement | null>;
  id?: string;
  moves: boolean;
  leaving: boolean;
  children: ReactNode;
}) {
  const entering = useEnterAnimation(box);
  return (
    <div
      ref={box}
      id={id}
      className="unfold"
      data-entering={(moves && entering) || undefined}
      data-exiting={leaving || undefined}
      inert={leaving || undefined}
    >
      <div className="unfold__in">{children}</div>
    </div>
  );
}
