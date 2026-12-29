import { render } from "@testing-library/react";
import { useRef } from "react";
import { watchPlays } from "../../test/played";
import { MovingRows, RowsMove, shortOrder } from "./RowsMove";

function Chips({ names }: { names: string[] }) {
  const line = useRef<HTMLDivElement>(null);
  return (
    <div ref={line}>
      <RowsMove list={line} order={names.join(" ")} />
      {names.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </div>
  );
}

test("the chips after the one that went slide along their line", () => {
  // jsdom lays nothing out: every chip is 60 px wide here
  const spy = vi.spyOn(Element.prototype, "getBoundingClientRect");
  spy.mockImplementation(function (this: Element) {
    const n = this.matches("span") ? [...(this.parentElement?.children ?? [])].indexOf(this) : 0;
    return new DOMRect(n * 60, 0, 60, 28);
  });
  const played = watchPlays();
  const { rerender } = render(<Chips names={["мост", "опора", "трос"]} />);
  rerender(<Chips names={["опора", "трос"]} />);
  expect(played.map(({ el, from }) => [el.textContent, from.translate])).toEqual([
    ["опора", "60px 0px"],
    ["трос", "60px 0px"],
  ]);
  spy.mockRestore();
});

test("a long list is never measured, even when it becomes short again", () => {
  const row = (n: number) => {
    const ids = Array.from({ length: n }, (_, i) => String(i));
    return (
      <MovingRows order={shortOrder(ids, (id) => id)}>
        {ids.map((id) => (
          <li key={id}>{id}</li>
        ))}
      </MovingRows>
    );
  };
  const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
  expect(shortOrder(Array<string>(10).fill("a"), (id) => id, 1)).toBeNull();
  const { rerender } = render(row(10));
  rerender(row(11));
  rerender(row(12));
  rerender(row(10));
  expect(measure).not.toHaveBeenCalled();
  rerender(row(9));
  expect(measure).toHaveBeenCalled();
  measure.mockRestore();
});
