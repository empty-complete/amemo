import { render, screen } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import { type Option, useSuggest } from "./Suggest";

const TAGS: Option[] = [{ id: "метео", label: "#метео" }];
const List = ({ options, word }: { options: Option[]; word: number | null }) =>
  useSuggest(options, word, () => {}).list;

test("the list comes out of the field once for a word, not after every key", () => {
  let grown = 0;
  const spy = vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-entering")) grown += 1;
    return [];
  });
  onTestFinished(() => spy.mockRestore());
  const { rerender } = render(<List options={[]} word={4} />);
  /** Whether the list grew: a key takes the options away until its answer comes. */
  const answered = (word: number) => {
    grown = 0;
    rerender(<List options={[]} word={word} />);
    expect(screen.queryByRole("listbox")).toBeNull();
    rerender(<List options={TAGS} word={word} />);
    expect(screen.getByRole("listbox")).not.toHaveAttribute("data-entering");
    return grown > 0;
  };
  expect(answered(4)).toBe(true);
  expect(answered(4)).toBe(false);
  expect(answered(12)).toBe(true);
  // the word is finished, and another one begins at its place
  rerender(<List options={[]} word={null} />);
  expect(answered(12)).toBe(true);
});
