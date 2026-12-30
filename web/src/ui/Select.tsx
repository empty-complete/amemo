// The app's one select (no native dropdown): React Aria Select with the menu panel of the crystal switcher
// (.crymenu). It takes the same <option> and <optgroup> children as a native <select>, so a screen changes only its tag.
// Two looks: «field» (in a form, a row, a window: the face of a button with its words in the middle, for the grey
// ground is only for what one types into) and «pill» (a filter pill; a value other than "" is marked active).
// Keyboard as in a native select: Space or Enter opens, arrows move, typing the first letters jumps to an entry.
import { Children, type CSSProperties, isValidElement, type ReactElement, type ReactNode } from "react";
import {
  Select as AriaSelect,
  Button,
  Header,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  SelectValue,
} from "react-aria-components";
import { Icon } from "./icons";
import "./ui.css";

/** A native select may have the value "", which React Aria does not take as a key. */
const EMPTY = "__empty__";
const toKey = (value: string) => (value === "" ? EMPTY : value);
const fromKey = (key: string) => (key === EMPTY ? "" : key);

type Option = {
  id: string;
  text: string;
  disabled: boolean;
  className?: string;
  note?: string;
  bad?: boolean;
};
type Group = { label: string | null; options: Option[] };

const text = (node: ReactNode): string =>
  Children.toArray(node)
    .map((c) =>
      typeof c === "string" || typeof c === "number"
        ? String(c)
        : isValidElement(c)
          ? text((c.props as { children?: ReactNode }).children)
          : "",
    )
    .join("");

/** Reads <option> and <optgroup> children (fragments and arrays included) into groups of entries. */
export function readOptions(children: ReactNode): Group[] {
  const groups: Group[] = [{ label: null, options: [] }];
  const walk = (node: ReactNode, into: Group) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      const el = child as ReactElement<{
        value?: string | number;
        children?: ReactNode;
        disabled?: boolean;
        className?: string;
        label?: string;
        "data-note"?: string;
        "data-tone"?: string;
      }>;
      if (el.type === "option") {
        const label = text(el.props.children);
        into.options.push({
          id: toKey(String(el.props.value ?? label)),
          text: label,
          disabled: !!el.props.disabled,
          className: el.props.className,
          note: el.props["data-note"],
          bad: el.props["data-tone"] === "bad",
        });
      } else if (el.type === "optgroup") {
        const group: Group = { label: el.props.label ?? "", options: [] };
        groups.push(group);
        walk(el.props.children, group);
      } else {
        walk(el.props.children, into);
      }
    });
  };
  walk(children, groups[0] as Group);
  return groups.filter((g) => g.options.length > 0);
}

export function Select({
  label,
  value,
  placeholder,
  onChange,
  children,
  look = "field",
  line,
  className,
  style,
  disabled,
  id,
  placement = "bottom start",
  defaultOpen,
  onOpenChange,
  around,
  "aria-describedby": describedBy,
}: {
  /** The accessible name (there is no visible label inside the control). */
  label: string;
  value: string;
  /** A prompt for an empty selection, without an entry in the list. */
  placeholder?: string;
  onChange: (value: string) => void;
  /** <option> and <optgroup> elements, as for a native select. data-note — a quiet word at the right end of the
   * entry, only in the list; data-tone="bad" — the entry takes something away. */
  children: ReactNode;
  look?: "field" | "pill";
  /** In a row of the settings: as wide as a field, for long entries. Without it the list takes one cell. */
  line?: boolean;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  id?: string;
  placement?: "bottom start" | "bottom end" | "top start" | "top end";
  /** The menu stands open from the start: the control has just been asked for. */
  defaultOpen?: boolean;
  /** A chosen entry closes the menu too; onChange comes first. */
  onOpenChange?: (open: boolean) => void;
  /** What stands around the entries of a long list: the search of ui/SelectFind.tsx. */
  around?: (list: ReactNode) => ReactNode;
  "aria-describedby"?: string;
}) {
  const groups = readOptions(children);
  const options = groups.flatMap((g) => g.options);
  const selected = options.find((o) => o.id === toKey(value));
  const disabledKeys = options.filter((o) => o.disabled).map((o) => o.id);
  const item = (o: Option) => (
    <ListBoxItem key={o.id} id={o.id} textValue={o.text} className="crymenu__item">
      {({ isSelected }) => (
        <>
          <span
            className={["crymenu__name", o.className].filter(Boolean).join(" ")}
            data-value={fromKey(o.id)}
            data-tone={o.bad ? "bad" : undefined}
            data-tip=""
          >
            {o.text}
          </span>
          {o.note && <span className="crymenu__note">{o.note}</span>}
          {isSelected && <Icon name="tick" />}
        </>
      )}
    </ListBoxItem>
  );
  const list = (
    <ListBox className="crymenu__list">
      {groups.map((g) =>
        g.label === null ? (
          g.options.map(item)
        ) : (
          <ListBoxSection key={`g:${g.label}`} className="uisel__group">
            <Header className="uisel__header">{g.label}</Header>
            {g.options.map(item)}
          </ListBoxSection>
        ),
      )}
    </ListBox>
  );
  const base = look === "pill" ? "crysel__btn uisel__pill" : "fld uisel__field";
  return (
    <AriaSelect
      aria-label={label}
      aria-describedby={describedBy}
      id={id}
      className={["uisel", line && "uisel--line", className].filter(Boolean).join(" ")}
      style={style}
      placeholder={placeholder}
      selectedKey={placeholder && !value ? null : toKey(value)}
      disabledKeys={disabledKeys}
      isDisabled={disabled}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      onSelectionChange={(key) => {
        if (key != null) onChange(fromKey(String(key)));
      }}
    >
      <Button className={base} data-active={(look === "pill" && value !== "") || undefined}>
        <SelectValue className={["uisel__value", selected?.className].filter(Boolean).join(" ")} />
        <Icon name="down" size={look === "pill" ? 14 : 16} className="uisel__chev" />
      </Button>
      <Popover className="crymenu uisel__menu" placement={placement} offset={4} containerPadding={8}>
        {around ? around(list) : list}
      </Popover>
    </AriaSelect>
  );
}
