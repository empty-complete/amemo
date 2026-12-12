// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=8-103
// source=web/src/features/settings/Row.tsx
// component=Switch
import figma from "figma";

const instance = figma.selectedInstance;
const checked = instance.getEnum("Checked", { true: "true", false: "false" });
const disabled = instance.getEnum("State", { default: false, focus: false, disabled: true });

export default {
  example: figma.code`<Switch label={label} checked={${checked}}${disabled ? " disabled" : ""} onChange={setOn} />`,
  imports: ['import { Switch } from "@/features/settings/Row"'],
  id: "settings-switch",
  metadata: { nestable: true },
};
