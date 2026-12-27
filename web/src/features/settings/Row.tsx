// Строки настроек на одной сетке (rows.css): подпись слева, значение справа, одна ширина кнопок и один правый край.
// Row — настройка, PageRow — вход на страницу, Item — строка списка, Group — строки под общим заголовком.
import { type ReactNode, type Ref, useId } from "react";
import { Icon } from "../../ui/icons";
import { InfoTip, type InfoTone } from "../../ui/InfoTip";
import "./rows.css";
import "./switch.css";

/** info — пояснение за значком рядом с подписью (tone — его вид); hint — одна строка под подписью: состояние или
 * ошибка этой строки, не пояснение. */
export function Row({
  ref,
  label,
  info,
  tone,
  hint,
  long,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  label: string;
  info?: ReactNode;
  tone?: InfoTone;
  hint?: ReactNode;
  /** a long value (a path, a list): the control goes to a line of its own under the label */
  long?: boolean;
  children?: ReactNode;
}) {
  return (
    <div ref={ref} className={long ? "settings__row settings__row--long" : "settings__row"}>
      <span>
        <span className="settings__label">
          {label}
          {info && <InfoTip tone={tone}>{info}</InfoTip>}
        </span>
        {hint && <small className="muted">{hint}</small>}
      </span>
      <span className="settings__ctl">{children}</span>
    </div>
  );
}

/** Строки одного рода; группа без строк не рисует и заголовка. */
export function Group({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: rows of settings, not fields of one form
    <div className="setgroup" role="group" aria-labelledby={title ? id : undefined}>
      {title && (
        <h3 id={id} className="setgroup__title">
          {title}
        </h3>
      )}
      <div className="setgroup__rows">{children}</div>
    </div>
  );
}

/** The inside of a row that leads on: its name, its value and «›». For a link (the page of the base, a kind). */
export function PageFace({ label, value }: { label: string; value?: ReactNode }) {
  return (
    <>
      <span>{label}</span>
      <span className="settings__ctl">
        {value != null && <span className="setvalue">{value}</span>}
        <Icon name="chev" size={13} />
      </span>
    </>
  );
}

/** A row that opens a page of the settings; `to` — the address of the page, by it the way back finds this row. */
export function PageRow({
  label,
  value,
  to,
  onOpen,
}: {
  label: string;
  value?: ReactNode;
  to?: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="settings__row settings__row--page" data-to={to} onClick={onOpen}>
      <PageFace label={label} value={value} />
    </button>
  );
}

/** Строка списка (ul.setlist): знак, имя и одна строка состояния, одна кнопка, «…». Последняя клетка есть всегда. */
export function Item({
  mark,
  name,
  state,
  action,
  menu,
  children,
}: {
  mark?: ReactNode;
  name: ReactNode;
  state?: ReactNode;
  action?: ReactNode;
  menu?: ReactNode;
  /** a block under the row: a question, an outcome */
  children?: ReactNode;
}) {
  return (
    <li className="setitem">
      {mark && <span className="setitem__mark">{mark}</span>}
      <span className="setitem__text">
        <span className="setitem__name">{name}</span>
        {state && <small className="muted">{state}</small>}
      </span>
      <span className="setitem__act">{action}</span>
      <span className="setitem__menu">{menu}</span>
      {children && <div className="setitem__more">{children}</div>}
    </li>
  );
}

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
