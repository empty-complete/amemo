import { EditorView } from "@codemirror/view";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { renderMarkdown } from "./markdown";
import { afterTurn, editorReady, readingReady, useTurn } from "./turn";

function Note() {
  const [writing, change] = useState(false);
  const turn = useTurn("turn", "draft", writing, change, false);
  return (
    <article className="rec__page" ref={turn.ref}>
      <button type="button" onClick={() => turn.setEditing(!writing)}>
        Править
      </button>
      <div className="rec__col">
        {writing ? (
          <div className="editor">
            <div className="bodyedit" />
          </div>
        ) : (
          <div className="rec__text">
            <div className="prose">Тропа</div>
          </div>
        )}
      </div>
    </article>
  );
}

test.each([
  [400, 0],
  [580, 80],
  [900, 200],
])("reading after writing stops at the real end of a %i px page", (height, expected) => {
  const { getByRole, getByText, container } = render(<Note />);
  const button = getByRole("button");
  const article = getByRole("article");
  fireEvent.click(button);
  const editor = container.querySelector(".bodyedit") as HTMLElement;
  const content = document.createElement("div");
  content.className = "cm-content";
  Object.defineProperty(content, "clientWidth", { value: 390 });
  editor.append(content);
  // This is the scrolling pane on desktop. The editor is taller than the text that replaces it.
  article.style.overflowY = "auto";
  Object.defineProperties(article, {
    scrollHeight: { get: () => (article.querySelector(".editor") ? 900 : Math.max(500, height)) },
    clientHeight: { value: 500 },
  });
  article.scrollTop = 200;
  fireEvent.click(button);
  expect(article).toHaveAttribute("data-turn");
  readingReady(getByText("Тропа"));
  expect(article).not.toHaveAttribute("data-turn");
  expect(article).not.toHaveAttribute("data-tail");
  expect(article.scrollTop).toBe(expected);
});

function hold() {
  const { container, getByRole, getByText } = render(<Note />);
  Object.defineProperty(getByText("Тропа"), "clientWidth", { value: 390 });
  fireEvent.click(getByRole("button"));
  expect(container.querySelector(".rec__page--still")).not.toBeNull();
  const host = container.querySelector<HTMLElement>(".bodyedit");
  if (!host) throw new Error("Missing editor");
  expect(host.closest(".rec__page")).toHaveAttribute("data-turn");
  return { container, host };
}

test("a viewport that never settles cannot keep the editor hidden or swallow pending focus", async () => {
  const { container, host } = hold();
  const focus = vi.fn();
  afterTurn(host, focus);
  expect(focus).not.toHaveBeenCalled();
  const view = new EditorView({ parent: host, doc: "Тропа" });
  vi.spyOn(view, "requestMeasure").mockImplementation(() => {});
  const leave = editorReady(view);
  try {
    await waitFor(() => expect(container.querySelector(".rec__page--still")).toBeNull());
    expect(host.closest(".rec__page")).not.toHaveAttribute("data-turn");
    expect(focus).toHaveBeenCalledOnce();
  } finally {
    leave?.();
    view.destroy();
  }
});

test("the picture of the page does not ask again for a page with scripts: its address opens once", () => {
  const { container, getByRole, getByText } = render(<Note />);
  const text = getByText("Тропа");
  Object.defineProperty(text, "clientWidth", { value: 390 });
  const frame = document.createElement("iframe");
  frame.src = "http://localhost:3000/run/1";
  text.append(frame);
  fireEvent.click(getByRole("button"));
  const still = container.querySelector(".rec__page--still iframe");
  expect(still).not.toBeNull();
  expect(still).not.toHaveAttribute("src");
});

test("a stalled first load keeps the picture for at most ten seconds", () => {
  vi.useFakeTimers();
  try {
    const { container, host } = hold();
    vi.advanceTimersByTime(9999);
    expect(container.querySelector(".rec__page--still")).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(container.querySelector(".rec__page--still")).toBeNull();
    expect(host.closest(".rec__page")).not.toHaveAttribute("data-turn");
  } finally {
    vi.useRealTimers();
  }
});

test("a departing editor releases the note unless a new one took over", async () => {
  const { container, host } = hold();
  const first = new EditorView({ parent: host });
  const next = new EditorView({ parent: host });
  try {
    editorReady(first)?.();
    const leave = editorReady(next);
    await Promise.resolve();
    expect(container.querySelector(".rec__page--still")).not.toBeNull();
    leave?.();
    await Promise.resolve();
    expect(container.querySelector(".rec__page--still")).toBeNull();
    expect(host.closest(".rec__page")).not.toHaveAttribute("data-turn");
  } finally {
    first.destroy();
    next.destroy();
  }
});

test("a failed formula import leaves the words and is retried in the next text", async () => {
  vi.doMock("katex", () => {
    throw new Error("offline");
  });
  try {
    const first = await renderMarkdown("Путь $x$");
    expect(first.querySelector("p")?.textContent).toBe("Путь x");
    expect(first.querySelector(".tex")?.textContent).toBe("x");
  } finally {
    vi.doUnmock("katex");
  }
  expect((await renderMarkdown("Путь $y$")).querySelector(".katex")).not.toBeNull();
});
