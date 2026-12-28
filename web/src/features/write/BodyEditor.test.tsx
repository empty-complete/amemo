import { EditorView } from "@codemirror/view";
import { render } from "@testing-library/react";
import BodyEditor from "./BodyEditor";

const none = { records: async () => [], objects: async () => [], tags: async () => [] };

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
