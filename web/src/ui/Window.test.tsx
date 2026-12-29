import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Button, Dialog, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { holdLeaving } from "../test/leaving";
import { choose, selectTrigger } from "../test/select";
import { Leaving } from "./Leaving";
import { Select } from "./Select";
import { Window, WindowFoot } from "./Window";

test("only the drawn heading keeps a number with its unit", () => {
  const title = "Change at −30 °C";
  render(
    <Window title={title}>
      <input aria-label="Name" defaultValue={title} />
    </Window>,
  );
  expect(screen.getByRole("heading").textContent).toBe("Change at −30\u00a0°C");
  expect(screen.getByRole("textbox")).toHaveValue(title);
});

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
  // a press without a pointer gives the focus to the window a frame later: Esc before that goes to the page
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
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

/** The last entry of a list does not choose, it asks for something new. */
function Accounts() {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Select label="Аккаунт" value="own" onChange={() => setAsking(true)}>
        <option value="own">Вера</option>
        <option value="add">Добавить ключ</option>
      </Select>
      <Window title="Новый ключ" isOpen={asking} onOpenChange={setAsking}>
        <input aria-label="Ключ" />
      </Window>
    </>
  );
}

test("a window opened from a list gives the focus back to the field of the list", async () => {
  const user = userEvent.setup();
  render(<Accounts />);
  await choose(user, "Аккаунт", "Добавить ключ");
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Ключ" })).toHaveFocus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(selectTrigger("Аккаунт")).toHaveFocus());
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

test("a window can leave together with the part that opened it", async () => {
  const leave = holdLeaving();
  const { rerender } = render(
    <Leaving>
      <Leaving>
        <Titled />
      </Leaving>
    </Leaving>,
  );
  const dialog = screen.getByRole("dialog");
  rerender(<Leaving>{null}</Leaving>);
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
});

test("without a window on the screen there is nothing to wait for", () => {
  const page = (shown: boolean) => <Leaving>{shown && <p>Загрузка</p>}</Leaving>;
  const { rerender } = render(page(true));
  expect(screen.getByText("Загрузка")).toBeInTheDocument();
  rerender(page(false));
  expect(screen.queryByText("Загрузка")).not.toBeInTheDocument();
});

/** A whole window: the title and × on top, what is inside, the buttons at its end. */
function Titled({ busy = false, onClose = () => {} }: { busy?: boolean; onClose?: () => void }) {
  const [sent, setSent] = useState(false);
  return (
    <Window title="Имя кристалла" busy={busy} onOpenChange={(open) => !open && onClose()}>
      <input type="checkbox" aria-label="Каждый день" />
      <div hidden>
        <input aria-label="В свёрнутом" />
      </div>
      <input aria-label="Имя" />
      <WindowFoot>
        {!sent && (
          <button type="button" onClick={() => setSent(true)}>
            Записать
          </button>
        )}
      </WindowFoot>
    </Window>
  );
}

test("a window with a title: the cursor is in its first field, × and Esc close it", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<Titled onClose={onClose} />);
  const dialog = screen.getByRole("dialog", { name: "Имя кристалла" });
  expect(screen.getByRole("textbox", { name: "Имя" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "Записать" }).parentElement).toHaveClass("modal__foot");
  await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("while a request runs neither × nor Esc closes the window", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<Titled busy onClose={onClose} />);
  expect(screen.getByRole("button", { name: "Закрыть" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(onClose).not.toHaveBeenCalled();
});

test("a button that is gone after its press leaves the focus in the window: Esc still closes it", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<Titled onClose={onClose} />);
  await user.click(screen.getByRole("button", { name: "Записать" }));
  // React Aria gives it back to the field that had it when the press was shorter than a frame, else the window has it
  await waitFor(() =>
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
  );
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledOnce();
});

/** The entry picked from the list draws the window anew in the moment the list closes. */
function Where() {
  const [to, setTo] = useState("");
  return (
    <Window title="Перенести">
      <Select label="Куда" value={to} onChange={setTo}>
        <option value="">Верхний уровень</option>
        <option value="Архив">Архив</option>
      </Select>
      <input aria-label="Имя" />
      <p>{`Будет в: ${to}`}</p>
    </Window>
  );
}

test("a list that closes in a window gives the focus back to its button, not to the window", async () => {
  const user = userEvent.setup();
  render(<Where />);
  const button = screen.getByRole("button", { name: /Куда$/ });
  button.focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("listbox");
  await user.keyboard("{End}{Enter}");
  expect(await screen.findByText("Будет в: Архив")).toBeInTheDocument();
  await waitFor(() => expect(button).toHaveFocus());
  // and it stays there once the frames of the window are over
  await new Promise((done) => setTimeout(done, 100));
  expect(button).toHaveFocus();
});
