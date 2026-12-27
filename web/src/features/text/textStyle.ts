import type { components } from "../../api/schema";

export type TextStyle = components["schemas"]["TemplateView"]["style"];

/** У новой версии службы могут быть другие слова. В текст попадает только то, что умеем показать. */
export function textAttributes(style: TextStyle) {
  const { font, size, width } = style ?? {};
  return {
    "data-font": font === "text" || font === "mono" ? font : undefined,
    "data-size": size === "text" || size === "small" ? size : undefined,
    "data-width": width === "text" || width === "wide" ? width : undefined,
  };
}
