import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Button, Dialog, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { holdLeaving } from "../test/leaving";
import { Leaving } from "./Leaving";
import { Window } from "./Window";

/** A window that stays mounted; its text goes together with the state that opened it. */
function Ask() {
  const [asked, setAsked] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setAsked("Физика")}>
        Открыть
      </button>
      <Window isOpen={asked != null} onOpenChange={() => setAsked(null)}>
        <Dialog aria-label="Вопрос">
          {asked}
          <input aria-label="Имя" />
        </Dialog>
      </Window>
    </>
  );
}

test("a window leaves with its content, takes no press and gives the focus back at once", async () => {
  const leave = holdLeaving();
  const user = userEvent.setup();
  render(<Ask />);
  const opener = screen.getByRole("button", { name: "Открыть" });
  await user.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Вопрос" });
  expect(dialog.closest(".modal-overlay")).not.toHaveAttribute("inert");
  await user.keyboard("{Escape}");
  expect(dialog).toHaveTextContent("Физика");
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(opener).toHaveFocus();
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

test("a window opened again while the last one leaves is a new one", async () => {
  holdLeaving();
  const user = userEvent.setup();
  render(<Ask />);
  const opener = screen.getByRole("button", { name: "Открыть" });
  await user.click(opener);
  await user.type(screen.getByRole("textbox", { name: "Имя" }), "черновик");
  await user.keyboard("{Escape}");
  await user.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Вопрос" });
  expect(dialog.closest(".modal-overlay")).not.toHaveAttribute("inert");
  expect(screen.getByRole("textbox", { name: "Имя" })).toHaveValue("");
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
});

test("a window comes from the place of the press, within its limit; without a place from its middle", async () => {
  const user = userEvent.setup();
  render(<Ask />);
  const opener = screen.getByRole("button", { name: "Открыть" });
  const from = () => {
    const { style } = screen.getByRole("dialog").closest(".modal") as HTMLElement;
    return [style.getPropertyValue("--from-x"), style.getPropertyValue("--from-y")];
  };
  fireEvent.pointerDown(opener, { clientX: 100, clientY: 900 });
  fireEvent.click(opener);
  expect(from()).toEqual(["100px", "320px"]);
  await user.keyboard("{Escape}");
  // the first one is still leaving for a moment
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  opener.focus();
  await user.keyboard("{Enter}");
  expect(from()).toEqual(["", ""]);
});

function Page() {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <MenuTrigger>
        <Button>Ещё</Button>
        <Popover>
          <Menu>
            <MenuItem onAction={() => setAsking(true)}>Открыть</MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      <Window isOpen={asking} onOpenChange={setAsking}>
        <Dialog aria-label="Вопрос">Точно?</Dialog>
      </Window>
    </>
  );
}

test("a window opened from a menu gives the focus back to the button of the menu", async () => {
  const user = userEvent.setup();
  render(<Page />);
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  await user.click(screen.getByRole("menuitem", { name: "Открыть" }));
  expect(screen.getByRole("dialog", { name: "Вопрос" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Ещё" })).toHaveFocus());
});

/** A dialog that its caller stops rendering (group B). */
function Rename({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <Window onOpenChange={onClose}>
      <Dialog aria-label="Имя">{name}</Dialog>
    </Window>
  );
}
function Rows() {
  const [name, setName] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setName("Физика")}>
        Открыть
      </button>
      <Leaving>{name && <Rename name={name} onClose={() => setName(null)} />}</Leaving>
    </>
  );
}

test("a dialog that is no longer rendered stays with what it had until its window is gone", async () => {
  const leave = holdLeaving();
  const user = userEvent.setup();
  render(<Rows />);
  const opener = screen.getByRole("button", { name: "Открыть" });
  await user.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Имя" });
  await user.keyboard("{Escape}");
  expect(dialog).toHaveTextContent("Физика");
  expect(opener).toHaveFocus();
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  await user.click(opener);
  expect(screen.getByRole("dialog", { name: "Имя" })).toHaveTextContent("Физика");
});

test("without a window on the screen there is nothing to wait for", () => {
  const page = (shown: boolean) => <Leaving>{shown && <p>Загрузка</p>}</Leaving>;
  const { rerender } = render(page(true));
  expect(screen.getByText("Загрузка")).toBeInTheDocument();
  rerender(page(false));
  expect(screen.queryByText("Загрузка")).not.toBeInTheDocument();
});
