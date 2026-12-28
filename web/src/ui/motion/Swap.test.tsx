import { render, screen } from "@testing-library/react";
import { watchPlays } from "../../test/played";
import { Swap } from "./Swap";

test("the old number fades over the new one, and only the new one is said", () => {
  const { container, rerender } = render(<Swap>{9}</Swap>);
  const played = watchPlays();
  rerender(<Swap>{9}</Swap>);
  expect(played).toEqual([]);
  rerender(<Swap>{10}</Swap>);
  expect(played.map(({ el, from }) => [el.textContent, from.opacity])).toEqual([
    ["10", 0],
    ["9", 1],
  ]);
  expect(screen.getByText("9")).toHaveAttribute("aria-hidden", "true");
  // the next one does not wait for the last
  rerender(<Swap>{11}</Swap>);
  expect(container).toHaveTextContent(/^1110$/);
});

test("a number is only the new one at once when nothing moves", () => {
  const { container, rerender } = render(<Swap>{9}</Swap>);
  const played = watchPlays("still");
  rerender(<Swap>{10}</Swap>);
  expect(container).toHaveTextContent(/^10$/);
  expect(played).toEqual([]);
});
