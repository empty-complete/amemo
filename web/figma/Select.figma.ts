// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=6-554
// source=web/src/ui/PillSelect.tsx
// component=PillSelect
import figma from "figma";

const instance = figma.selectedInstance;
const value = instance.getString("Value");

export default {
  example: figma.code`<PillSelect label="${value}" value="${value}" onChange={setValue}>
  <option value="${value}">${value}</option>
</PillSelect>`,
  imports: ['import { PillSelect } from "@/ui/PillSelect"'],
  id: "pill-select",
  metadata: { nestable: true },
};
