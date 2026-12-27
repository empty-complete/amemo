import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { onTestFinished, vi } from "vitest";
import { holdLeaving } from "../test/leaving";
import { Fold, Unfold } from "./Fold";

/** The text under the button goes together with the state that opened it, as a list of one chosen row does. */
function Row({ start = false, still }: { start?: boolean; still?: boolean }) {
  const [text, setText] = useState<string | null>(start ? "Ключ" : null);
  return (
    <>
      <button type="button" aria-expanded={!!text} onClick={() => setText(text ? null : "Ключ")}>
        Ещё
      </button>
      <Unfold open={!!text} still={still}>
        <p>{text}</p>
      </Unfold>
    </>
  );
}

test("a block under a button leaves with what it held and takes no press meanwhile", async () => {
  const leave = holdLeaving();
  const user = userEvent.setup();
  render(<Row />);
  expect(document.querySelector(".unfold")).toBeNull();
  const button = screen.getByRole("button", { name: "Ещё" });
  await user.click(button);
  const text = screen.getByText("Ключ");
  await user.click(button);
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(text).toHaveTextContent("Ключ");
  expect(text.closest(".unfold")).toHaveAttribute("inert");
  await leave.done();
  expect(text).not.toBeInTheDocument();
});

test("a block opens by its height after a press, not when it was open or the page opened it", async () => {
  let grown = 0;
  const spy = vi.spyOn(Element.prototype, "getAnimations").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-entering")) grown += 1;
    return [];
  });
  onTestFinished(() => spy.mockRestore());
  const user = userEvent.setup();
  const first = render(<Row start />);
  expect(grown).toBe(0);
  const button = screen.getByRole("button", { name: "Ещё" });
  await user.click(button);
  await user.click(button);
  expect(grown).toBeGreaterThan(0);
  first.unmount();
  grown = 0;
  render(<Row still />);
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  expect(screen.getByText("Ключ")).toBeInTheDocument();
  expect(grown).toBe(0);
});

test("a fold whose caller drops the content on closing closes over it", async () => {
  // the panel of React Aria says that it is closed by aria-hidden
  const leave = holdLeaving((el) => el.getAttribute("aria-hidden") === "true");
  const user = userEvent.setup();
  function Details() {
    const [open, setOpen] = useState(false);
    return (
      <Fold summary="Сведения" open={open} onOpenChange={setOpen}>
        {open && <p>Ключ</p>}
      </Fold>
    );
  }
  render(<Details />);
  const button = screen.getByRole("button", { name: "Сведения" });
  await user.click(button);
  const text = screen.getByText("Ключ");
  await user.click(button);
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(text).toBeInTheDocument();
  await leave.done();
  expect(text).not.toBeInTheDocument();
});
