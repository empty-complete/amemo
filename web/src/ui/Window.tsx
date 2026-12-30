// A window over the page (React Aria Modal) that comes out of the place of the press and leaves in 120 ms
// (styles/move.css). While it leaves it keeps its content, takes no press and no key, and the focus is already back
// where it came from. A dialog that its caller stops rendering needs <Leaving> around it: see ui/Leaving.tsx.
// Every window of amemo is this one. With a title it is drawn whole: the title and × on top, what is inside, and the
// buttons in <WindowFoot> at its end. Without a title the caller draws its own <Dialog>: the settings, the field of a
// new thought, the first launch.
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { IconButton } from "./IconButton";
import { OnScreen, useStays } from "./Leaving";
import { useHeld } from "./motion/useHeld";
import { drawTitle } from "./textMarks";
import "./window.css";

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

/** The entry of a menu or of a list to choose from is gone when its window closes: the button of that menu takes the
 * focus instead of it. */
function openerOf(el: HTMLElement | null): HTMLElement | null {
  const menu = el?.closest('[role="menu"], [role="listbox"]');
  if (!menu) return el;
  const named = (menu.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.closest("button"));
  const button = named.find((x) => x && !menu.contains(x));
  if (button) return openerOf(button);
  // a list that stands in the page itself keeps its entries
  return menu.getAttribute("role") === "menu" ? null : el;
}

function opening(by?: Element | null): Opening {
  const el = focused();
  const box = (by === undefined ? el : by)?.getBoundingClientRect();
  const fresh = by === undefined && press && Date.now() - press.at < FRESH ? press : null;
  const middle = box?.width ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
  return { opener: openerOf(el), from: fresh ?? middle };
}
const nobody: Opening = { opener: null, from: null };

const within = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));

/** Inputs nobody types in. */
const PRESSED = ["hidden", "file", "checkbox", "radio"];

/** The first field to type in that is seen as the window opens: not one in a closed fold, not one far down. */
function firstField(box: HTMLElement) {
  const { top } = box.getBoundingClientRect();
  return [...box.querySelectorAll<HTMLInputElement>("input:enabled, textarea:enabled")].find(
    (el) =>
      !PRESSED.includes(el.type) &&
      !el.closest("[hidden]") &&
      el.getBoundingClientRect().bottom - top <= window.innerHeight,
  );
}

/** Where the focus of a window is. */
function Focus({ box, open }: { box: RefObject<HTMLElement | null>; open: boolean }) {
  // it starts in the first field, unless something in the window asked for it (autoFocus): this effect runs after
  // those of the content and before the one of React Aria, which gives the focus to the window itself
  useEffect(() => {
    if (box.current && !box.current.contains(document.activeElement)) firstField(box.current)?.focus();
  }, [box]);
  // whether the last thing with the focus was in the window itself, not in a list over it
  const inside = useRef(true);
  useEffect(() => {
    const at = (e: FocusEvent) => {
      inside.current = !!box.current?.contains(e.target as Node);
    };
    document.addEventListener("focusin", at);
    return () => document.removeEventListener("focusin", at);
  }, [box]);
  // a button that its own press took away took the focus along: the window has it then, so Esc still closes it. A
  // list that closes in the same moment gives the focus back to its button in the next frame: that one is waited for
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const take = () => {
      if (document.activeElement === document.body) box.current?.focus();
    };
    frame = requestAnimationFrame(() => {
      if (inside.current) take();
      else frame = requestAnimationFrame(take);
    });
    return () => cancelAnimationFrame(frame);
  });
  return null;
}

/** The buttons of a window: lower right and always seen; the last one does what the window is for. */
export function WindowFoot({ children }: { children: ReactNode }) {
  return <div className="modal__foot">{children}</div>;
}

export function Window({
  title,
  role,
  label,
  describedBy,
  busy = false,
  isOpen = true,
  onOpenChange,
  isDismissable = true,
  isKeyboardDismissDisabled = false,
  by,
  className = "modal",
  children,
}: {
  /** The words on top; the window then has × beside them. */
  title?: ReactNode;
  /** «alertdialog»: a question about something that cannot be taken back. */
  role?: "dialog" | "alertdialog";
  /** A fuller name for a reader, where the title alone does not tell the windows apart. */
  label?: string;
  /** The id of the text a reader hears after the title. */
  describedBy?: string;
  /** A request runs: the window waits for it, no way of closing works. */
  busy?: boolean;
  isOpen?: boolean;
  /** Called with false when the person closes the window: ×, Esc or a press outside. */
  onOpenChange?: (open: boolean) => void;
  /** Whether a press outside closes it. */
  isDismissable?: boolean;
  isKeyboardDismissDisabled?: boolean;
  /** The window comes from this element, whatever was pressed; null — from its own middle. */
  by?: Element | null;
  /** Class of the window itself. */
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLElement>(null);
  const stays = useStays();
  const open = isOpen && stays;
  const held = useHeld({ title, label, content: children }, open);
  // each opening is a new window (key), also one that comes while the last is leaving: its fields are fresh and it
  // takes the focus
  const [now, setNow] = useState(() => ({ open, turn: 0, ...(open ? opening(by) : nobody) }));
  if (now.open !== open) setNow(open ? { open, turn: now.turn + 1, ...opening(by) } : { ...now, open });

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
      isDismissable={isDismissable && !busy}
      isKeyboardDismissDisabled={isKeyboardDismissDisabled || busy}
      className="modal-overlay"
      inert={!open || undefined}
    >
      <Modal ref={place} className={className}>
        <OnScreen />
        {held.title == null ? (
          held.content
        ) : (
          <Dialog
            ref={box}
            className="modal__in"
            role={role}
            aria-label={held.label}
            aria-describedby={describedBy}
          >
            <div className="modal__bar">
              <Heading slot="title">
                {typeof held.title === "string" ? drawTitle(held.title) : held.title}
              </Heading>
              <IconButton
                icon="cross"
                label={t("window.close")}
                isDisabled={busy}
                onPress={() => onOpenChange?.(false)}
              />
            </div>
            {held.content}
            <Focus box={box} open={open} />
          </Dialog>
        )}
      </Modal>
    </ModalOverlay>
  );
}
