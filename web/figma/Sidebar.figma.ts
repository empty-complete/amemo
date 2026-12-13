// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=18-1587
// source=web/src/app/shell/Sidebar.tsx
// component=Sidebar
// The component takes its content from app state, not from props: the Figma variants show states of the same component.
import figma from "figma";

export default {
  example: figma.code`<Sidebar chatOpen={chatOpen} onChat={toggleChat} />`,
  imports: ['import { Sidebar } from "@/app/shell/Sidebar"'],
  id: "sidebar",
  metadata: { nestable: false },
};
