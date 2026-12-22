// Tests drive the app's Select (ui/Select.tsx) as a person does: the trigger is a button named «<value> <label>»,
// the entries are options of the list it opens.
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The trigger of the select named label (inside scope, when given). */
export function selectTrigger(label: string, scope?: HTMLElement): HTMLElement {
  const q = scope ? within(scope) : screen;
  return q.getByRole("button", { name: new RegExp(`(^|\\s)${esc(label)}$`) });
}

/** Opens the select named label and picks the entry named option. */
export async function choose(user: UserEvent, label: string, option: string | RegExp, scope?: HTMLElement) {
  await user.click(selectTrigger(label, scope));
  await user.click(await screen.findByRole("option", { name: option }));
}
