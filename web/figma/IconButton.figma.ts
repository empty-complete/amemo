// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=6-462
// source=web/src/app/shell/TopBar.tsx (.iconbtn in web/src/app/shell/shell.css)
// component=iconbtn
import figma from "figma";

const instance = figma.selectedInstance;
const icon = instance.getInstanceSwap("Icon");
const iconCode = icon && icon.type === "INSTANCE" ? icon.executeTemplate().example : undefined;
const disabled = instance.getEnum("State", {
  default: false,
  hover: false,
  focus: false,
  pressed: false,
  disabled: true,
});

export default {
  example: figma.code`<button type="button" className="iconbtn"${disabled ? " disabled" : ""}>
  ${iconCode}
</button>`,
  id: "icon-button",
  metadata: { nestable: true },
};
