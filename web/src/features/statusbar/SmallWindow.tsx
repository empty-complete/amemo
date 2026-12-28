import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { Button, Dialog, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useHeld } from "../../ui/motion/useHeld";
import { Window } from "../../ui/Window";
import { Outline } from "./Outline";

export type Part = "keeper" | "usage" | "trouble";
export type Place = {
  phone: boolean;
  open: Part | null;
  show: (part: Part | null) => void;
};

export function Row({ name, value, go }: { name: string; value?: string; go: () => void }) {
  return (
    <Button className="small__row" onPress={go}>
      <span>{name}</span>
      {value && <span>{value}</span>}
      <Icon name="chev" />
    </Button>
  );
}

export function Meter({ percent, high }: { percent: number; high?: boolean }) {
  return (
    <span className="sbar__meter" aria-hidden="true" data-high={high || undefined}>
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}

// A live answer can replace the focused button. Keep its place, including when a trouble leaves the list.
function Content({
  label,
  children,
  phone,
  close,
}: {
  label: string;
  children: ReactNode;
  phone: boolean;
  close: () => void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const first = useRef(true);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const buttons = () => [...node.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const active = document.activeElement;
    if (first.current || !active || active === document.body || active.matches('[role="dialog"]')) {
      const all = buttons();
      (all[position.current] ?? all[0])?.focus({ preventScroll: true });
      first.current = false;
    }
    const remember = () => {
      position.current = buttons().findIndex((b) => b === document.activeElement);
    };
    const key = (e: KeyboardEvent) => {
      if (phone || e.defaultPrevented) return;
      const all = buttons();
      if (e.key === "Escape" || (e.key === "Tab" && e.target === (e.shiftKey ? all[0] : all.at(-1)))) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    node.addEventListener("focusin", remember);
    node.addEventListener("keydown", key);
    return () => {
      node.removeEventListener("focusin", remember);
      node.removeEventListener("keydown", key);
    };
  });
  return (
    <Dialog aria-label={label} className="small">
      <div ref={box}>
        {children}
        {phone && (
          <Button className="iconbtn small__close" aria-label={t("window.close")} onPress={close}>
            <Icon name="cross" />
          </Button>
        )}
      </div>
    </Dialog>
  );
}

/** The words of an open window went away. It holds the focus inside until it has closed: the figure gets it then. */
export function toKeeper() {
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>(".sbar__catalyst")?.focus({ preventScroll: true }),
  );
}

/** One trigger, with a non-modal window above it or a sheet on a phone. */
export function SmallWindow({
  part,
  place: { open, phone, show },
  label,
  name,
  tip,
  tone,
  item,
  children,
}: {
  part: Part;
  place: Place;
  label: string;
  name: string;
  tip?: string;
  tone?: string;
  item: ReactNode;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const visible = open === part || (phone && part === "keeper" && open === "usage");
  const held = useHeld({ name, children }, visible);
  const close = () => {
    show(null);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!visible || phone) return;
    const outside = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node) || pop.current?.contains(target) || trigger.current?.contains(target))
        return;
      show(null);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [phone, show, visible]);
  const key = phone && part === "keeper" ? held.name : part;
  const content = (
    <Content key={key} label={held.name} phone={phone} close={close}>
      {held.children}
    </Content>
  );
  return (
    <>
      <Tip text={tip ?? label} isDisabled={!tip || visible} placement={phone ? "bottom" : "top"}>
        <Button
          ref={trigger}
          className={`sbar__item sbar__${part === "keeper" ? "catalyst" : part}`}
          aria-haspopup="dialog"
          aria-expanded={visible}
          data-tone={tone}
          onPress={() => show(visible ? null : part)}
        >
          <span className="sr-only">{label}</span>
          <span className="sbar__shown" aria-hidden="true">
            {item}
          </span>
        </Button>
      </Tip>
      {phone ? (
        <Window isOpen={visible} onOpenChange={close} className="modal small-sheet">
          {content}
        </Window>
      ) : (
        <Popover
          ref={pop}
          triggerRef={trigger}
          isOpen={visible}
          isNonModal
          onOpenChange={(next) => !next && close()}
          shouldCloseOnInteractOutside={(el) => !trigger.current?.contains(el)}
          placement={part === "trouble" ? "top end" : "top start"}
          offset={0}
          shouldFlip={false}
          containerPadding={8}
          className="small-pop"
        >
          <Outline by={trigger} right={part === "trouble"} />
          {content}
        </Popover>
      )}
    </>
  );
}
