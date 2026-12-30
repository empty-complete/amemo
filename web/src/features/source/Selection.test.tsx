import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { findQuote } from "./quote";
import { usePickerSelection } from "./Selection";

function Picker({ onSelect }: { onSelect: (text: string, page: number, spans: string[]) => void }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const held = usePickerSelection(root, onSelect, { target: 1, quotes: [] });
  return (
    <>
      <section ref={setRoot} data-held={!!held}>
        <div data-page="4">
          <div className="textLayer">
            <span>Ветровая нагрузка</span>
            <span>на фасад</span>
          </div>
        </div>
      </section>
      <p>Вне страницы</p>
    </>
  );
}

test("касание, совместимый mouseup и ручки выделения передают каждую границу один раз", () => {
  const select = vi.fn();
  render(<Picker onSelect={select} />);
  const line = screen.getByText("Ветровая нагрузка");
  const doc = line.closest("section");
  const selection = window.getSelection() as Selection;
  const node = line.firstChild as Text;
  const words = ["Ветровая нагрузка", "на фасад"];
  fireEvent.touchStart(line);
  selection.setBaseAndExtent(node, 0, node, 8);
  fireEvent.touchEnd(line);
  fireEvent.mouseUp(line);
  fireEvent(document, new Event("selectionchange"));
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenLastCalledWith("Ветровая", 4, words, { span: 0, offset: 0 });
  expect(doc).toHaveAttribute("data-held", "true");
  selection.setBaseAndExtent(node, 8, node, 9);
  fireEvent(document, new Event("selectionchange"));
  expect(doc).toHaveAttribute("data-held", "true");
  expect(select).toHaveBeenCalledTimes(1);
  selection.setBaseAndExtent(node, node.length, node, 0);
  fireEvent(document, new Event("selectionchange"));
  expect(select).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenLastCalledWith(words[0], 4, words, { span: 0, offset: 0 });
  selection.removeAllRanges();
  fireEvent(document, new Event("selectionchange"));
  expect(doc).toHaveAttribute("data-held", "false");
  expect(select).toHaveBeenCalledTimes(2);
});

test("позднее выделение после touchend остаётся в пределах PDF", () => {
  const select = vi.fn();
  render(<Picker onSelect={select} />);
  const line = screen.getByText("на фасад");
  const selection = window.getSelection() as Selection;
  selection.removeAllRanges();
  fireEvent.touchEnd(line);
  selection.selectAllChildren(line);
  fireEvent(document, new Event("selectionchange"));
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith("на фасад", 4, expect.any(Array), { span: 1, offset: 0 });
  const outside = screen.getByText("Вне страницы");
  selection.setBaseAndExtent(line, 0, outside, 1);
  fireEvent(document, new Event("selectionchange"));
  fireEvent.mouseUp(line);
  expect(select).toHaveBeenCalledTimes(1);
  expect(line.closest("section")).toHaveAttribute("data-held", "false");
  selection.removeAllRanges();
});

test("одинаковые слова в строке и другой колонке различаются и внутри mark", () => {
  const select = vi.fn();
  render(<Picker onSelect={select} />);
  const first = screen.getByText("Ветровая нагрузка");
  const second = screen.getByText("на фасад");
  const marked = document.createElement("mark");
  marked.textContent = "Ветер";
  first.textContent = "Ветер";
  second.replaceChildren("Ветер ", marked);
  const sel = window.getSelection() as Selection;
  const words = ["Ветер", "Ветер Ветер"];
  fireEvent.touchStart(first);
  sel.selectAllChildren(first);
  fireEvent.touchEnd(first);
  sel.setBaseAndExtent(second.firstChild as Text, 0, second.firstChild as Text, 5);
  fireEvent(document, new Event("selectionchange"));
  sel.setBaseAndExtent(marked.firstChild as Text, 5, marked.firstChild as Text, 0);
  fireEvent(document, new Event("selectionchange"));
  fireEvent.mouseUp(second);
  expect(select).toHaveBeenCalledTimes(3);
  expect(select).toHaveBeenNthCalledWith(1, "Ветер", 4, words, { span: 0, offset: 0 });
  expect(select).toHaveBeenNthCalledWith(2, "Ветер", 4, words, { span: 1, offset: 0 });
  expect(select).toHaveBeenNthCalledWith(3, "Ветер", 4, words, { span: 1, offset: 6 });
  const anchor = { span: 1, offset: 6 };
  expect(findQuote(words, "Ветер", undefined, anchor)?.start).toEqual(anchor);
  expect(findQuote(words, "етер", undefined, anchor)?.start).toEqual({ span: 1, offset: 7 });
  expect(findQuote(["Ветер.", words[1] ?? ""], "Ветер.", undefined, anchor)).toBeNull();
  expect(findQuote(words, "Ветер")?.start).toEqual({ span: 0, offset: 0 });
  sel.removeAllRanges();
});
