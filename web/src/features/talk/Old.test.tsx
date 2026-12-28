import { render, screen } from "@testing-library/react";
import { useRef } from "react";
import { watchPlays } from "../../test/played";
import { useTall } from "./edge";
import { Old } from "./Old";

function Open({ tall }: { tall: { current: number } }) {
  const box = useRef<HTMLElement>(null);
  useTall(box, tall);
  return <section ref={box}>Запасной трос</section>;
}
function Card({ left }: { left: boolean }) {
  const tall = useRef(0);
  return left ? <Old words="Не записано" tall={tall} back={() => {}} /> : <Open tall={tall} />;
}

test("a card put away goes up to its line; a line of yesterday is just there", () => {
  const spy = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get");
  spy.mockImplementation(function (this: HTMLElement) {
    return this.tagName === "SECTION" ? 180 : 28;
  });
  const played = watchPlays();
  const { rerender } = render(<Card left />);
  expect(played).toEqual([]);
  rerender(<Card left={false} />);
  rerender(<Card left />);
  const box = screen.getByText("Не записано").closest("div");
  expect(played.map(({ el, from }) => [el === box, from.height ?? from.opacity])).toEqual([
    [true, 0],
    [true, "180px"],
  ]);
  spy.mockRestore();
});
