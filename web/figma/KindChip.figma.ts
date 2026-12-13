// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=8-185
// source=web/src/ui/KindChip.tsx
// component=KindChip
import figma from "figma";

const instance = figma.selectedInstance;
const label = instance.getString("Kind");
// the family comes from the kind code; one representative code per family
const kind = instance.getEnum("Family", { source: "fact", work: "note", object: "artifact" });

export default {
  example: figma.code`<KindChip kind="${kind}" label="${label}" />`,
  imports: ['import { KindChip } from "@/ui/KindChip"'],
  id: "kind-chip",
  metadata: { nestable: true },
};
