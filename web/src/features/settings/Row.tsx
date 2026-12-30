// Строки настроек на одной сетке (rows.css): подпись слева, управление справа, один правый край на странице.
// Row — настройка, PageRow — вход на страницу, Item — строка списка, Group — строки под общим заголовком. Неудача
// выглядит одинаково везде (Fault): под именем красный знак и сразу за ним красные слова.
import { type ReactNode, type Ref, type RefObject, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { InfoTip, type InfoTone, Sign } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import "./rows.css";
import "./switch.css";

/** The first Esc clears the search, the next one belongs to the page or the window. */
export function SearchField({
  label,
  value,
  onChange,
  field,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  field?: RefObject<HTMLInputElement | null>;
  className?: string;
}) {
  const { t } = useTranslation();
  const local = useRef<HTMLInputElement>(null);
  const input = field ?? local;
  return (
    <div className={className ? `setfind ${className}` : "setfind"}>
      <Icon name="search" />
      <input
        ref={input}
        className="fld"
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !value || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          onChange("");
        }}
      />
      {value && (
        <button
          type="button"
          aria-label={t("settings.clear")}
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}

/** The one form of a fault. why — what the sign itself opens; after — quiet words that go on: when it was. */
export function Fault({
  children,
  why,
  after,
  role,
}: {
  children: ReactNode;
  why?: ReactNode;
  after?: ReactNode;
  /** «alert» for what has just happened, nothing for what was so when the page opened */
  role?: "alert";
}) {
  return (
    <span className="setfault" role={role}>
      {why ? <InfoTip tone="error">{why}</InfoTip> : <Sign />}
      <span className="setfault__words">{children}</span>
      {after && <span className="setfault__after">{after}</span>}
    </span>
  );
}

/** info — пояснение за знаком сразу после подписи (tone — его вид); value — значение, которое только читают; fault —
 * что не вышло; hint — одна тихая строка под подписью: состояние, не пояснение. */
export function Row({
  ref,
  label,
  info,
  tone,
  value,
  fault,
  why,
  hint,
  long,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  label: ReactNode;
  info?: ReactNode;
  tone?: InfoTone;
  /** Shortened when it has no room; the whole of it comes in the hint of the program. */
  value?: ReactNode;
  fault?: ReactNode;
  /** what the sign of the fault opens */
  why?: ReactNode;
  hint?: ReactNode;
  /** the label is a sentence or a name somebody wrote: it takes two lines beside the control */
  long?: boolean;
  children?: ReactNode;
}) {
  const hasValue = value != null && typeof value !== "boolean" && value !== "";
  return (
    <div ref={ref} className="settings__row" data-long={long || undefined} data-value={hasValue || undefined}>
      <span className="settings__label" data-lines={long ? 2 : undefined}>
        {label}
        {info && <InfoTip tone={tone}>{info}</InfoTip>}
      </span>
      {hasValue && (
        <span className="setvalue" data-tip="">
          {value}
        </span>
      )}
      {children != null && children !== false && <span className="settings__ctl">{children}</span>}
      {fault && (
        <Fault role="alert" why={why}>
          {fault}
        </Fault>
      )}
      {hint && <small className="settings__hint">{hint}</small>}
    </div>
  );
}

/** Строки одного рода; группа без строк не рисует и заголовка. */
export function Group({
  title,
  label,
  info,
  tone,
  action,
  dense,
  short,
  children,
}: {
  title?: string;
  /** the name for a reader where the first row is the title itself */
  label?: string;
  info?: ReactNode;
  tone?: InfoTone;
  /** the button of the group, at the right end of its title */
  action?: ReactNode;
  /** a table one only reads (keys, facts, a log): rows of 40 px */
  dense?: boolean;
  /** a list of short names: on a phone its buttons stay beside them */
  short?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: rows of settings, not fields of one form
    <div className="setgroup" role="group" aria-label={label} aria-labelledby={title ? id : undefined}>
      {(title || action) && (
        <div className="setgroup__head">
          {title && (
            <h3 id={id} className="setgroup__title">
              {title}
            </h3>
          )}
          {info && <InfoTip tone={tone}>{info}</InfoTip>}
          {action && <div className="setgroup__act">{action}</div>}
        </div>
      )}
      <div className="setgroup__rows" data-dense={dense || undefined} data-short={short || undefined}>
        {children}
      </div>
    </div>
  );
}

/** The inside of a row that leads on: its name, its value and «›». For a link (the page of the base, a kind). */
export function PageFace({ label, value, fault }: { label: string; value?: ReactNode; fault?: ReactNode }) {
  return (
    <>
      <span className="settings__label">{label}</span>
      <PageEnd value={value} />
      {fault && <Fault>{fault}</Fault>}
    </>
  );
}

const PageEnd = ({ value }: { value?: ReactNode }) => (
  <>
    {value != null && (
      <span className="setvalue" data-tip="">
        {value}
      </span>
    )}
    <Icon name="chev" className="setgo" />
  </>
);

/** A row that opens a page of the settings; `to` — the address of the page, by it the way back finds this row. */
export function PageRow({
  label,
  info,
  tone,
  value,
  fault,
  why,
  to,
  onOpen,
}: {
  label: string;
  info?: ReactNode;
  tone?: InfoTone;
  value?: ReactNode;
  fault?: ReactNode;
  why?: ReactNode;
  to?: string;
  onOpen: () => void;
}) {
  const row = {
    className: "settings__row settings__row--page",
    "data-value": value != null || undefined,
  };
  if (!info && !why)
    return (
      <button type="button" {...row} data-to={to} onClick={onOpen}>
        <PageFace label={label} value={value} fault={fault} />
      </button>
    );
  // no button inside of a button: with a mark in the row only its name is one, over the whole row
  return (
    <div {...row}>
      <span className="settings__label">
        <button type="button" className="setreach" data-to={to} onClick={onOpen}>
          {label}
        </button>
        {info && <InfoTip tone={tone}>{info}</InfoTip>}
      </span>
      <PageEnd value={value} />
      {fault && <Fault why={why}>{fault}</Fault>}
    </div>
  );
}

/** Строка списка (ul.setlist): знак, имя и одна строка под ним, одна кнопка, «…». Клетка «…» есть у всех строк
 * страницы, как только она есть у одной. */
export function Item({
  place,
  mark,
  name,
  note,
  info,
  tone,
  state,
  fault,
  why,
  after,
  action,
  done,
  menu,
  to,
  open,
  onOpen,
  children,
}: {
  /** the id of what the row is about: by it a window that closes finds its row (data-place) */
  place?: string;
  mark?: ReactNode;
  name: ReactNode;
  /** a quiet word after the name */
  note?: ReactNode;
  info?: ReactNode;
  tone?: InfoTone;
  /** the line under the name */
  state?: ReactNode;
  /** in the place of that line: what is wrong, why (behind the sign) and since when */
  fault?: ReactNode;
  why?: ReactNode;
  after?: ReactNode;
  action?: ReactNode;
  /** it is already so («Выбрана»): a tick with the word in the place of the button */
  done?: string;
  menu?: ReactNode;
  /** the row opens a page: its address and the way there; «›» stands in the last cell */
  to?: string;
  /** the row does not lead on: it folds and unfolds what stands under it, and its «›» turns */
  open?: boolean;
  onOpen?: () => void;
  /** a block under the row: a question, an outcome */
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <li className={onOpen ? "setitem setitem--page" : "setitem"} data-place={place}>
      {mark && <span className="setitem__mark">{mark}</span>}
      <span className="setitem__text">
        <span className="setitem__name">
          {onOpen ? (
            <button
              type="button"
              className="setreach"
              data-tip=""
              data-to={to}
              aria-expanded={open}
              aria-describedby={state && !fault ? id : undefined}
              onClick={onOpen}
            >
              {name}
            </button>
          ) : (
            <span data-tip="">{name}</span>
          )}
          {note && <span className="setitem__note">{note}</span>}
          {info && <InfoTip tone={tone}>{info}</InfoTip>}
        </span>
        {fault ? (
          <Fault why={why} after={after}>
            {fault}
          </Fault>
        ) : (
          (state || done) && (
            <small id={id} className="setitem__sub" data-tip="">
              {state}
              {done && (
                // on a phone there is no cell for the tick: the same word stands in this line
                <span className="setitem__phone">
                  {state ? " · " : ""}
                  {state ? done.toLocaleLowerCase() : done}
                </span>
              )}
            </small>
          )
        )}
      </span>
      <span className="setitem__act">
        {done ? (
          <span className="setitem__state">
            <Icon name="tick" />
            {done}
          </span>
        ) : (
          action
        )}
      </span>
      <span className="setitem__menu">{menu ?? (onOpen && <Icon name="chev" className="setgo" />)}</span>
      {children && <div className="setitem__more">{children}</div>}
    </li>
  );
}

/** A group with nothing in it, a search that finds nothing: one quiet line. */
export const None = ({ children }: { children: ReactNode }) => (
  <p className="setnone" role="status">
    {children}
  </p>
);

/** The place of a control that is still read: the label is there at once, nothing jumps when the control comes. */
export const Gray = ({ of }: { of?: "line" | "switch" | "text" }) => (
  <span className="setgray waits" data-of={of} aria-hidden="true" />
);

/** Rows of a list that is still read: two lines each. */
export const GrayRows = ({ count = 3 }: { count?: number }) => (
  <ul className="setlist" aria-hidden="true">
    {Array.from({ length: count }, (_, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: equal places without a content
      <li key={i} className="setitem">
        <span className="setitem__text setitem__text--gray">
          <Gray of="text" />
          <Gray of="text" />
        </span>
      </li>
    ))}
  </ul>
);

/** A wheel and what is being done; a reader hears the words. */
export const Waiting = ({ children }: { children: ReactNode }) => (
  <span className="setwait" role="status">
    <span className="setwheel" aria-hidden="true" />
    {children}
  </span>
);

/** Переключатель в строке настройки. */
export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="settings__switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sr-only">{label}</span>
    </label>
  );
}
