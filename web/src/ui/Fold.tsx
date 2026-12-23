// The app's disclosure (in place of <details>): a quiet line with a chevron that opens a block under it. React Aria
// Disclosure: a real button with aria-expanded, Enter and Space toggle it.
import type { ReactNode } from "react";
import { Button, Disclosure, DisclosurePanel, Heading } from "react-aria-components";
import { Icon } from "./icons";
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
      <DisclosurePanel className="uifold__panel">{children}</DisclosurePanel>
    </Disclosure>
  );
}
