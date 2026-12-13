// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=8-164
// source=web/src/ui/InfoTip.tsx
// component=InfoTip
import figma from "figma";

const instance = figma.selectedInstance;
const text = instance.findText("text", { traverseInstances: true });
const hint = text && text.type === "TEXT" ? text.textContent : "";

export default {
  example: figma.code`<InfoTip>${hint}</InfoTip>`,
  imports: ['import { InfoTip } from "@/ui/InfoTip"'],
  id: "info-tip",
  metadata: { nestable: true },
};
