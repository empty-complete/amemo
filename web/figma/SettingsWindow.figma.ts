// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=18-1839
// source=web/src/features/settings/SettingsWindow.tsx
// component=SettingsWindow
// The component takes its content from app state, not from props: the Figma variants show states of the same component.
import figma from "figma";

export default {
  example: figma.code`<SettingsWindow />`,
  imports: ['import SettingsWindow from "@/features/settings/SettingsWindow"'],
  id: "settings-window",
  metadata: { nestable: false },
};
