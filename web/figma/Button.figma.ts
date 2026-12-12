// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=6-436
// source=web/src/app/shell/TopBar.tsx (HeroUI Button from @heroui/react; .pillbtn, .chipbtn, .navlink look)
// component=Button
import figma from "figma";

const instance = figma.selectedInstance;
const label = instance.getString("Label");
const variant = instance.getEnum("Variant", {
  primary: "primary",
  secondary: "secondary",
  tertiary: "tertiary",
  ghost: "ghost",
});
const size = instance.getEnum("Size", { sm: "sm", md: "md" });
const disabled = instance.getEnum("State", {
  default: false,
  hover: false,
  focus: false,
  pressed: false,
  disabled: true,
});
const icon = instance.getBoolean("Show icon") ? instance.getInstanceSwap("Icon") : null;
const iconCode = icon && icon.type === "INSTANCE" ? icon.executeTemplate().example : undefined;

export default {
  example: figma.code`<Button variant="${variant}" size="${size}"${disabled ? " isDisabled" : ""}>
  ${iconCode}${label}
</Button>`,
  imports: ['import { Button } from "@heroui/react"'],
  id: "button",
  metadata: { nestable: true },
};
