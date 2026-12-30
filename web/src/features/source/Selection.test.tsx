import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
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
  expect(select).toHaveBeenLastCalledWith("Ветровая", 4, words);
  expect(doc).toHaveAttribute("data-held", "true");
  selection.setBaseAndExtent(node, 8, node, 9);
  fireEvent(document, new Event("selectionchange"));
  expect(doc).toHaveAttribute("data-held", "true");
  expect(select).toHaveBeenCalledTimes(1);
  selection.setBaseAndExtent(node, node.length, node, 0);
  fireEvent(document, new Event("selectionchange"));
  expect(select).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenLastCalledWith(words[0], 4, words);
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
  const outside = screen.getByText("Вне страницы");
  selection.setBaseAndExtent(line, 0, outside, 1);
  fireEvent(document, new Event("selectionchange"));
  fireEvent.mouseUp(line);
  expect(select).toHaveBeenCalledTimes(1);
  expect(line.closest("section")).toHaveAttribute("data-held", "false");
  selection.removeAllRanges();
});
