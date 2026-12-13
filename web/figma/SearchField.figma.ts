// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=6-528
// source=web/src/features/palette/CommandField.tsx
// component=CommandField
// The component takes its content from app state, not from props: the Figma variants show states of the same component.
import figma from "figma";

export default {
  example: figma.code`<CommandField ref={input} />`,
  imports: ['import { CommandField } from "@/features/palette/CommandField"'],
  id: "command-field",
  metadata: { nestable: false },
};
