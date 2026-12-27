import { sends } from "./keys";

const key = (flags: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: "Enter", ...flags });

test("Enter sends from a keyboard, and the touch return key makes a line", () => {
  expect(sends(key(), "send")).toBe(true);
  expect(sends(key(), "enter")).toBe(false);
  for (const hint of ["send", "enter"] as const) {
    expect(sends(key({ ctrlKey: true }), hint)).toBe(true);
    expect(sends(key({ metaKey: true }), hint)).toBe(true);
    expect(sends(key({ shiftKey: true }), hint)).toBe(false);
    expect(sends(key({ isComposing: true }), hint)).toBe(false);
    expect(sends(key({ keyCode: 229 }), hint)).toBe(false);
  }
});
