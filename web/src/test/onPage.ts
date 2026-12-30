// What the page of a record gives the editor that is mounted alone in a test.
import { act } from "@testing-library/react";
import type { From } from "../features/write/land";
import type { EditorSession } from "../features/write/RecordEditor";

/** done — a press on «Готово» at the head of the page; base — the stored text the typed one began from. */
export function onPage(base?: Record<string, unknown>) {
  const end: EditorSession["end"] = { current: null };
  const start: From | undefined = base && { id: "", n: 1, payload: base };
  const session: EditorSession = {
    of: { by: "", crystal: "c", base: null },
    start,
    seen: true,
    name: "Стройка",
    end,
    stays: { current: false },
    rests: { current: false },
  };
  return { session, done: () => act(() => void end.current?.("press")) };
}
