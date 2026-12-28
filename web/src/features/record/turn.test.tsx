import { EditorView } from "@codemirror/view";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterTurn, editorReady, useTurn } from "./turn";

function Note() {
  const [writing, change] = useState(false);
  const turn = useTurn("turn", "draft", writing, change, false);
  return (
    <article className="note" ref={turn.ref}>
      <button type="button" onClick={() => turn.setEditing(true)}>
        Править
      </button>
      {writing ? (
        <div className="editor">
          <div className="bodyedit" />
        </div>
      ) : (
        <div className="prose">Тропа</div>
      )}
    </article>
  );
}

test("a viewport that never settles cannot keep the editor hidden or swallow pending focus", async () => {
  const { container, getByRole, getByText } = render(<Note />);
  Object.defineProperty(getByText("Тропа"), "clientWidth", { value: 390 });
  fireEvent.click(getByRole("button"));
  expect(container.querySelector(".note--still")).not.toBeNull();
  const host = container.querySelector<HTMLElement>(".bodyedit");
  if (!host) throw new Error("Missing editor");
  const focus = vi.fn();
  afterTurn(host, focus);
  expect(focus).not.toHaveBeenCalled();
  const view = new EditorView({ parent: host, doc: "Тропа" });
  vi.spyOn(view, "requestMeasure").mockImplementation(() => {});
  const leave = editorReady(view);
  try {
    await waitFor(() => expect(container.querySelector(".note--still")).toBeNull());
    expect(host.closest(".note")).not.toHaveAttribute("data-turn");
    expect(focus).toHaveBeenCalledOnce();
  } finally {
    leave?.();
    view.destroy();
  }
});
