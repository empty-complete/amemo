// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=10-243
// source=web/src/app/shell/TopBar.tsx
// component=TopBar
// The component takes its content from app state, not from props: the Figma variants show states of the same component.
import figma from "figma";

export default {
  example: figma.code`<TopBar />`,
  imports: ['import { TopBar } from "@/app/shell/TopBar"'],
  id: "top-bar",
  metadata: { nestable: false },
};
