import { Button, Dropdown, Label } from "@heroui/react";
import type { Deed } from "../../ui/ChoiceBar";
import { Icon } from "../../ui/icons";

export function DocumentMenu({ label, deeds, primary }: { label: string; deeds: Deed[]; primary?: boolean }) {
  return (
    <Dropdown>
      <Button size="sm" variant={primary ? "primary" : "outline"} aria-label={label}>
        {primary && (
          <span className="docs-add__plus">
            <Icon name="plus" />
          </span>
        )}
        <span className="docs-menu__name">
          {label}
          <Icon name="down" />
        </span>
      </Button>
      <Dropdown.Popover>
        <Dropdown.Menu
          disabledKeys={deeds.filter((d) => d.disabled).map((d) => d.id)}
          onAction={(id) => deeds.find((d) => d.id === id)?.run()}
        >
          {deeds.map((d) => (
            <Dropdown.Item key={d.id} id={d.id} textValue={d.label}>
              <Label>{d.label}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
