import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import BodyEditor from "./BodyEditor";
import { blockPreview, paragraphEnd } from "./blockPreview";

const none = { records: async () => [], objects: async () => [], tags: async () => [] };
const shown = () => EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement);

/** The second letter comes right after the page has drawn the first one. */
function Typing() {
  const [value, setValue] = useState("");
  useLayoutEffect(() => {
    if (value === "о") shown()?.dispatch({ changes: { from: 1, insert: "н" }, userEvent: "input.type" });
  }, [value]);
  return <BodyEditor value={value} onChange={setValue} label="Текст" placeholder="" suggest={none} />;
}

test("a letter that comes while the former one is being drawn stays in the text", () => {
  render(<Typing />);
  act(() => shown()?.dispatch({ changes: { from: 0, insert: "о" }, userEvent: "input.type" }));
  expect(shown()?.state.doc.toString()).toBe("он");
});

test("Esc right after a letter goes on to the page: no list of names stands yet", () => {
  render(<Typing />);
  act(() => shown()?.dispatch({ changes: { from: 0, insert: "м" }, userEvent: "input.type" }));
  const text = document.querySelector(".cm-content") as HTMLElement;
  expect(fireEvent.keyDown(text, { key: "Escape", keyCode: 27 })).toBe(true);
});

test("the hint of an empty editor follows its words: the name of the @ kind may come later", () => {
  const editor = (placeholder: string) => (
    <BodyEditor value="" onChange={() => {}} label="Текст" placeholder={placeholder} suggest={none} />
  );
  const { container, rerender } = render(editor("Текст. @ — person"));
  const hint = () => container.querySelector(".cm-placeholder")?.textContent;
  expect(hint()).toBe("Текст. @ — person");
  rerender(editor("Текст. @ — человек"));
  expect(hint()).toBe("Текст. @ — человек");
});

test("stored blocks show Markdown and a blank line grows at the caret", async () => {
  const value = "Текст\nИ ещё\n\n- [x] план\n\n> [!note]- День\n> Утро\n\n| Путь |\n|---|\n| Низ |";
  const change = vi.fn();
  const { container } = render(
    <BodyEditor
      value={value}
      record={{ id: "atm:one", text: value }}
      live
      onChange={change}
      label="Текст"
      placeholder=""
      suggest={none}
    />,
  );
  const view = EditorView.findFromDOM(container.querySelector(".cm-content") as HTMLElement);
  if (!view) throw new Error("Missing editor");
  expect(paragraphEnd(view, 1)).toBe(value.indexOf("\n\n"));
  expect(container.querySelector(".task__box")).toHaveAttribute("data-done");
  expect(container.querySelector("details")).not.toHaveAttribute("open");
  expect(container.querySelectorAll(".cm-lp-gap")).toHaveLength(3);
  const cell = container.querySelector("td");
  if (!cell) throw new Error("Missing table");
  fireEvent.click(cell);
  expect(container.querySelector("table")).toBeNull();
  expect(view.state.selection.main.head).toBe(value.indexOf("| Путь"));
  act(() => view.dispatch({ selection: { anchor: view.state.doc.line(3).from } }));
  await waitFor(() => expect(container.querySelectorAll(".cm-lp-gap")).toHaveLength(2));
  expect(container.querySelector("td")).toHaveTextContent("Низ");
  expect(view.state.doc.toString()).toBe(value);
  expect(change).not.toHaveBeenCalled();
});

test("composition can start at the stored caret before the focus notification", () => {
  const value = "К **реке**";
  const { container } = render(
    <BodyEditor
      value={value}
      record={{ id: "atm:one", text: value }}
      live
      onChange={() => {}}
      label="Текст"
      placeholder=""
      suggest={none}
    />,
  );
  const view = EditorView.findFromDOM(container.querySelector(".cm-content") as HTMLElement);
  if (!view) throw new Error("Missing editor");
  const anchor = value.indexOf("реке");
  act(() => view.dispatch({ selection: { anchor } }));
  expect(container.querySelector(".cm-block strong")).toHaveTextContent("реке");
  fireEvent.compositionStart(view.contentDOM);
  expect(container.querySelector(".cm-block")).toBeNull();
  expect(view.state.selection.main.head).toBe(anchor);
  fireEvent.compositionEnd(view.contentDOM);
  expect(view.state.doc.toString()).toBe(value);
});

test.each(["text", "file"])("a drawn list accepts a %s drop at CodeMirror's position", async (kind) => {
  const doc = "Путь\n\n- Река\n- Мост";
  const view = new EditorView({ parent: document.body, doc, extensions: blockPreview() });
  try {
    const item = view.contentDOM.querySelector(".cm-block li");
    if (!item) throw new Error("Missing list");
    vi.spyOn(view, "posAtCoords").mockReturnValue(doc.length);
    const text = " вдали";
    const dataTransfer = {
      files: kind === "file" ? [new File([text], "path.txt", { type: "text/plain" })] : [],
      getData: () => (kind === "file" ? "" : text),
    };
    expect(fireEvent.dragOver(item, { dataTransfer })).toBe(false);
    expect(fireEvent.drop(item, { dataTransfer })).toBe(false);
    await waitFor(() => expect(view.state.doc.toString()).toBe(doc + text));
  } finally {
    view.destroy();
  }
});

test("a paste is told together with the last words that were cut out", () => {
  const told = vi.fn();
  const { container } = render(
    <BodyEditor
      value={"Один\nДва\nТри"}
      onChange={() => {}}
      onPasted={told}
      label="Текст"
      placeholder=""
      suggest={none}
    />,
  );
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement);
  view?.dispatch({ changes: { from: 0, to: 9 }, userEvent: "delete.cut" });
  view?.dispatch({ changes: { from: 3, insert: "\nОдин\nДва" }, userEvent: "input.paste" });
  expect(told.mock.calls).toEqual([["\nОдин\nДва", "Три", "Один\nДва\n"]]);
});

test("Ctrl+Z takes back what was typed, never the starting text of a kind", () => {
  const editor = (value: string) => (
    <BodyEditor value={value} quiet onChange={() => {}} label="Текст" placeholder="" suggest={none} />
  );
  const { container, rerender } = render(editor("## Решили\n"));
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement);
  if (!view) throw new Error("Missing editor");
  rerender(editor("## Чему научились\n"));
  rerender(editor("## Вопрос\n"));
  expect(undo(view)).toBe(false);
  view.dispatch({ changes: { from: 10, insert: "Трос" }, userEvent: "input.type" });
  expect(view.state.doc.toString()).toBe("## Вопрос\nТрос");
  expect(undo(view)).toBe(true);
  expect(undo(view)).toBe(false);
  expect(view.state.doc.toString()).toBe("## Вопрос\n");
});
