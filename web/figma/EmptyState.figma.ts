// url=https://www.figma.com/design/W8RN7NYBP50tNgtYcj22AO/amemo?node-id=10-951
// source=web/src/ui/RegionState.tsx
// component=RegionState
import figma from "figma";

const instance = figma.selectedInstance;
const state = instance.getEnum("State", { empty: "empty", error: "error", loading: "loading" });
const text = instance.findText("text");
const message = text && text.type === "TEXT" ? text.textContent : "";

const example =
  state === "empty"
    ? figma.code`<RegionState state="empty" text="${message}" />`
    : state === "error"
      ? figma.code`<RegionState state="error" message="${message}" retry={retry} />`
      : figma.code`<RegionState state="loading" />`;

export default {
  example,
  imports: ['import { RegionState } from "@/ui/RegionState"'],
  id: "region-state",
  metadata: { nestable: true },
};
