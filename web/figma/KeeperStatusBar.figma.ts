// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=10-259
// source=web/src/features/chat/AgentStatusBar.tsx
// component=AgentStatusBar
// The component takes its content from app state, not from props: the Figma variants show states of the same component.
import figma from "figma";

export default {
  example: figma.code`<AgentStatusBar />`,
  imports: ['import { AgentStatusBar } from "@/features/chat/AgentStatusBar"'],
  id: "agent-status-bar",
  metadata: { nestable: false },
};
