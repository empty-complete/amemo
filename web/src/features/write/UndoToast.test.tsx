import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { watchPlays } from "../../test/played";
import { Window, WindowFoot } from "../../ui/Window";
import { enqueue, failed, notice, resetQueue, say, UNDO_MS } from "./submitQueue";
import { UndoToasts } from "./UndoToast";

afterEach(() => {
  resetQueue();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test("the time to undo stands under the pointer and the focus, and then goes on", async () => {
  vi.useFakeTimers();
  render(<UndoToasts />);
  // the network is not of interest: a packet of its own address
  const run = vi.fn(() => Promise.resolve());
  const body = { proposals: [], links: [] };
  act(() => {
    enqueue({ label: "Мачта", what: "Мачта", kind: "note", about: [], body, run });
  });
  const undo = screen.getByRole("button", { name: "Отменить" });
  act(() => undo.focus());
  await pass(UNDO_MS * 2);
  expect(run).not.toHaveBeenCalled();
  act(() => undo.blur());
  await pass(UNDO_MS / 2);
  const over = vi.spyOn(screen.getByRole("status"), "matches").mockReturnValue(true);
  fireEvent.pointerMove(undo);
  await pass(UNDO_MS * 2);
  expect(run).not.toHaveBeenCalled();
  over.mockReturnValue(false);
  await pass(UNDO_MS / 2 + 500);
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
});

test("a pointer that only lay where the line came does not stop its time", async () => {
  vi.useFakeTimers();
  render(<UndoToasts />);
  vi.spyOn(screen.getByRole("status"), "matches").mockReturnValue(true);
  act(() => failed("Не записалось: «Мачта»."));
  expect(screen.getByRole("alert")).toHaveTextContent("Не записалось: «Мачта».");
  await pass(UNDO_MS + 500);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a line that is gone fades where it stood: no press and no reader finds it there", async () => {
  const user = userEvent.setup();
  const played = watchPlays();
  render(<UndoToasts />);
  act(() => failed("Не записалось: «Мачта»."));
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(played.map((p) => [p.from, p.ms])).toEqual([[{ opacity: 1 }, 150]]);
  const copy = played[0]?.el as HTMLElement;
  expect(copy).toHaveTextContent("Не записалось: «Мачта».");
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull();
  expect(screen.queryByRole("button", { name: "Закрыть" })).toBeNull();
  copy.remove();
});

test("a line that leads somewhere has one button, and one that stays can be closed", async () => {
  const user = userEvent.setup();
  render(<UndoToasts />);
  const open = vi.fn();
  act(() => failed("Не записалось: «Мачта».", { word: "Открыть", press: open }));
  await user.click(screen.getByRole("button", { name: "Открыть" }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).toBeNull();
  act(() => notice("Черновики: 3", { word: "Показать", press: open }, true));
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Черновики: 3/)).toBeNull();
});

test("over a window the line is read, reached by Tab and pressed, and the window stays", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const back = vi.fn();
  render(
    <>
      <UndoToasts />
      <Window title="Приложения" onOpenChange={close}>
        <button type="button">Отключить</button>
      </Window>
    </>,
  );
  act(() => screen.getByRole("button", { name: "Отключить" }).focus());
  act(() => say("cursor", "Отключено: Cursor", "Вернуть", back));
  await user.tab();
  expect(screen.getByRole("button", { name: "Вернуть" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(back).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
});

test("over a sheet the line stands above it, over a window as high as the page above its buttons", async () => {
  const sizes = { page: window.innerHeight, sheet: 300 };
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".undo-stack")) return 44;
    if (this.matches(".modal__foot")) return 64;
    return this.matches(".modal") ? sizes.sheet : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(() => sizes.page - sizes.sheet);
  const page = (open: boolean) => (
    <>
      <UndoToasts />
      {open && (
        <Window title="Удалить?" onOpenChange={vi.fn()}>
          <WindowFoot>
            <button type="button">Удалить</button>
          </WindowFoot>
        </Window>
      )}
    </>
  );
  const { rerender } = render(page(false));
  const lines = screen.getByRole("status");
  act(() => say("cursor", "Отключено: Cursor", "Вернуть", vi.fn()));
  expect(lines.style.bottom).toBe("");
  rerender(page(true));
  await waitFor(() => expect(lines.style.bottom).toBe("308px"));
  rerender(page(false));
  await waitFor(() => expect(lines.style.bottom).toBe(""));
  sizes.sheet = sizes.page - 24;
  rerender(page(true));
  await waitFor(() => expect(lines.style.bottom).toBe("72px"));
});
