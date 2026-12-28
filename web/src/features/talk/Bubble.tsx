import { type ReactNode, type Ref, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { asksMenu } from "../../app/shell/FrameMenu";
import { Icon } from "../../ui/icons";
import type { Row } from "./rows";
import { bubbleOf, useTools } from "./tools";

const LONG_PRESS = 500;

/** Mine at the lower right, his at the lower left with the edge of his bubble going round it. */
function Tail({ mine }: { mine: boolean }) {
  return (
    <svg className="tbub__tail" viewBox="0 0 9 12" aria-hidden="true" focusable="false">
      {mine ? (
        <path d="M1 0C1 5 4 10 9 12H0V0Z" />
      ) : (
        <>
          <path d="M8 0C8 5 5 10 0 11.5H9V0Z" />
          <path d="M8 0C8 5 5 10 0 11.5H9" />
        </>
      )}
    </svg>
  );
}

export function Bubble({
  row,
  mine = false,
  wide,
  fresh,
  muted,
  busy,
  menu,
  children,
  ref,
}: {
  row: Row;
  mine?: boolean;
  /** As wide as a bubble gets, whatever is in it. */
  wide?: boolean;
  /** It has just been sent: it comes from a little below. */
  fresh?: boolean;
  muted?: boolean;
  busy?: boolean;
  menu: boolean;
  children: ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  const { t } = useTranslation();
  const tools = useTools();
  const name = bubbleOf(row.id, mine);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The menu has come out of this very press: the event of the system says nothing new. */
  const pressed = useRef(false);
  const from = useRef({ x: 0, y: 0 });
  const calm = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div
      className="tmsg"
      data-mine={mine || undefined}
      data-wide={wide || undefined}
      data-new={fresh || undefined}
    >
      <article
        ref={ref}
        className="tbub"
        aria-label={t(mine ? "talk.you" : "talk.he")}
        aria-busy={busy || undefined}
        data-bubble={name}
        data-muted={muted || undefined}
        tabIndex={-1}
        onContextMenu={(e) => {
          if (!menu) return;
          e.preventDefault();
          calm();
          if (!pressed.current)
            tools.menu(row, mine, { el: e.currentTarget, byKey: e.button !== 2 && e.detail === 0 });
        }}
        onKeyDown={(e) => {
          if (!menu || !asksMenu(e) || e.target !== e.currentTarget) return;
          e.preventDefault();
          tools.menu(row, mine, { el: e.currentTarget, byKey: true });
        }}
        onPointerDown={(e) => {
          pressed.current = false;
          calm();
          if (!menu || e.pointerType !== "touch") return;
          const el = e.currentTarget;
          from.current = { x: e.clientX, y: e.clientY };
          timer.current = setTimeout(() => {
            pressed.current = true;
            tools.menu(row, mine, { el, byKey: false });
          }, LONG_PRESS);
        }}
        onPointerMove={(e) => {
          if (Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > 10) calm();
        }}
        onPointerUp={calm}
        onPointerCancel={calm}
      >
        <Tail mine={mine} />
        {children}
        {menu && (
          <button
            type="button"
            className="tbub__dots"
            tabIndex={-1}
            aria-label={t("talk.actions")}
            aria-haspopup="menu"
            aria-expanded={tools.opened === name}
            onClick={(e) => {
              const el = e.currentTarget.closest<HTMLElement>(".tbub");
              if (el) tools.menu(row, mine, { el, byKey: e.detail === 0 });
            }}
          >
            <Icon name="more" />
          </button>
        )}
      </article>
    </div>
  );
}

/** Something was said, and one icon beside it does the deed that belongs to it. */
export function Says({
  children,
  bad,
  alert,
  act,
}: {
  children: ReactNode;
  bad?: boolean;
  alert?: boolean;
  act?: ReactNode;
}) {
  return (
    <span className="tsays" data-bad={bad || undefined} role={alert ? "alert" : undefined}>
      <span>{children}</span>
      {act}
    </span>
  );
}
