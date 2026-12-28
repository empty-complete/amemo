import { type TextStyle, textAttributes } from "./textStyle";

test("в текст попадают только знакомые слова оформления: у новой службы могут быть другие", () => {
  const style = { font: "url(unknown)", size: "text", width: "full" } as unknown as TextStyle;
  expect(textAttributes(style)).toEqual({ "data-size": "text" });
  expect(textAttributes(undefined)).toEqual({});
});
