// «⋯»: what else can be done here, each deed by its name. Beside the one button of a bar or a window.
import { Button, Dropdown, Label } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { Deed } from "./ChoiceBar";
import { Icon } from "./icons";

export function More({ deeds, label }: { deeds: readonly Deed[]; label?: string }) {
  const { t } = useTranslation();
  return (
    <Dropdown>
      <Button
        isIconOnly
        size="sm"
        variant="ghost"
        aria-label={label ?? t("record.more")}
        isDisabled={deeds.every((d) => d.disabled)}
      >
        <Icon name="more" />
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
