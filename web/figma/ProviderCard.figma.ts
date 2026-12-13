// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=18-1684
// source=web/src/features/keeper/ProviderCard.tsx
// component=ProviderCard
// The component takes its content from app state, not from props: the Figma variants show states of the same component.
import figma from "figma";

export default {
  example: figma.code`<ProviderCard provider={provider} />`,
  imports: ['import { ProviderCard } from "@/features/keeper/ProviderCard"'],
  id: "provider-card",
  metadata: { nestable: false },
};
