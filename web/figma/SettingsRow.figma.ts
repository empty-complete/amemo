// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=8-461
// source=web/src/features/settings/Row.tsx
// component=Row
import figma from "figma";

const instance = figma.selectedInstance;
const label = instance.getString("Label");
const control = instance.getEnum("Control", { switch: "switch", select: "select", input: "input" });
const child = instance.findInstance(control);
const controlCode = child && child.type === "INSTANCE" ? child.executeTemplate().example : undefined;
const info = instance.getBoolean("Show info");

export default {
  example: figma.code`<Row label="${label}"${info ? " info={info}" : ""}>
  ${controlCode}
</Row>`,
  imports: ['import { Row } from "@/features/settings/Row"'],
  id: "settings-row",
  metadata: { nestable: true },
};
