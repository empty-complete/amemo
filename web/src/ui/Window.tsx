// A window over the page (React Aria Modal) that comes out of the place of the press and leaves in 120 ms
// (styles/move.css). While it leaves it keeps its content, takes no press and no key, and the focus is already back
// where it came from. A dialog that its caller stops rendering needs <Leaving> around it: see ui/Leaving.tsx.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Modal, ModalOverlay } from "react-aria-components";
import { OnScreen, useStays } from "./Leaving";
import { useHeld } from "./motion/useHeld";

type Point = { x: number; y: number };
/** What opened a window: the element that gets the focus back, and the place the window comes from. */
type Opening = { opener: HTMLElement | null; from: Point | null };

/** The last press. A key takes its place: then the window comes from the element with the focus. */
let press: (Point & { at: number }) | null = null;
/** A window that opens later than this after a press (its part was loading for long) has nothing to do with it. */
const FRESH = 2000;
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (e) => {
      press = { x: e.clientX, y: e.clientY, at: Date.now() };
    },
    true,
  );
  window.addEventListener(
    "keydown",
    () => {
      press = null;
    },
    true,
  );
}

const focused = () => {
  const el = document.activeElement;
  return el instanceof HTMLElement && el !== document.body ? el : null;
};

/** The entry of a menu is gone when its window closes: the button of that menu takes the focus instead of it. */
function openerOf(el: HTMLElement | null): HTMLElement | null {
  const menu = el?.closest('[role="menu"]');
  if (!menu) return el;
  const named = (menu.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id));
  return openerOf(named.find((x) => x && !menu.contains(x)) ?? null);
}

function opening(): Opening {
  const el = focused();
  const box = el?.getBoundingClientRect();
  const fresh = press && Date.now() - press.at < FRESH ? press : null;
  const middle = box?.width ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
  return { opener: openerOf(el), from: fresh ?? middle };
}
const nobody: Opening = { opener: null, from: null };

const within = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));

export function Window({
  isOpen = true,
  onOpenChange,
  isDismissable,
  isKeyboardDismissDisabled,
  className = "modal",
  overlay = "modal-overlay",
  children,
}: {
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  isDismissable?: boolean;
  isKeyboardDismissDisabled?: boolean;
  /** Class of the window itself. */
  className?: string;
  /** Class of the dimmed page under it. */
  overlay?: string;
  children: ReactNode;
}) {
  const stays = useStays();
  const open = isOpen && stays;
  const content = useHeld(children, open);
  // each opening is a new window (key), also one that comes while the last is leaving: its fields are fresh and it
  // takes the focus
  const [now, setNow] = useState(() => ({ open, turn: 0, ...(open ? opening() : nobody) }));
  if (now.open !== open) setNow(open ? { open, turn: now.turn + 1, ...opening() } : { ...now, open });

  const back = useRef<HTMLDivElement>(null);
  const { opener } = now;
  // an effect of the parent: by now the page under the window is no longer inert
  useEffect(() => {
    if (open || !opener?.isConnected) return;
    const at = document.activeElement;
    if (at && at !== document.body && !back.current?.contains(at)) return;
    opener.focus({ preventScroll: true });
  }, [open, opener]);

  const from = useRef(now.from);
  from.current = now.from;
  const place = useCallback((el: HTMLDivElement | null) => {
    if (!el || !from.current) return;
    const box = el.getBoundingClientRect();
    el.style.setProperty("--from-x", `${within(from.current.x - box.left - box.width / 2, 480)}px`);
    el.style.setProperty("--from-y", `${within(from.current.y - box.top - box.height / 2, 320)}px`);
  }, []);

  return (
    <ModalOverlay
      key={now.turn}
      ref={back}
      isOpen={open}
      onOpenChange={onOpenChange}
      isDismissable={isDismissable}
      isKeyboardDismissDisabled={isKeyboardDismissDisabled}
      className={overlay}
      inert={!open || undefined}
    >
      <Modal ref={place} className={className}>
        <OnScreen />
        {content}
      </Modal>
    </ModalOverlay>
  );
}
