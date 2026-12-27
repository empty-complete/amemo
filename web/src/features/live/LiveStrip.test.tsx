// The line of who edits a cloud record in reading: «Вместе» and «Своя версия» for a person who may write.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithApp } from "../../test/render";
import { LiveStrip } from "./LiveStrip";
import { liveStream } from "./stream";

const stream = liveStream as unknown as { handle: (event: string, data: string) => void };
const ANNA = { uid: "a", name: "Анна", since: "2026-12-27T14:05:00Z" };
const edits = (people: Record<string, unknown>[]) =>
  act(() =>
    stream.handle(
      "hello",
      JSON.stringify({
        crystal: "strip",
        live: true,
        open: true,
        you: { uid: "me", name: "Я" },
        editing: [{ record: "r", people }],
      }),
    ),
  );
afterEach(() => edits([]));

it("in reading: «Анна правит» · «Вместе» · «Своя версия» (spec-27 live-9)", async () => {
  edits([ANNA]);
  const [onTogether, onOwn] = [vi.fn(), vi.fn()];
  const strip = { crystal: "strip", record: "atm:r", editing: false, onTogether, onOwn };
  await renderWithApp(<LiveStrip {...strip} />);
  expect(await screen.findByText("Анна правит")).toBeInTheDocument();
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Вместе", "Своя версия"]);
  await userEvent.setup().click(screen.getByRole("button", { name: "Вместе" }));
  expect(onTogether).toHaveBeenCalledTimes(1);
  expect(onOwn).not.toHaveBeenCalled();
});

it("a reader sees the line alone; so does the open editor, where «Вместе» stands above the text", async () => {
  edits([ANNA]);
  const { container, unmount } = await renderWithApp(
    <LiveStrip crystal="strip" record="atm:r" editing={false} />,
  );
  expect(await within(container).findByText("Анна правит")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
  unmount();
  await renderWithApp(
    <LiveStrip crystal="strip" record="atm:r" editing onTogether={vi.fn()} onOwn={vi.fn()} />,
  );
  expect(await screen.findByText("Анна тоже правит")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});

it("my own other computer is named, and there is nobody to ask (spec-27 live-9)", async () => {
  edits([{ uid: "me", name: "Я", since: ANNA.since, device: "Ноутбук" }]);
  await renderWithApp(<LiveStrip crystal="strip" record="atm:r" editing={false} onOwn={vi.fn()} />);
  expect(await screen.findByText("Вы на другом компьютере: Ноутбук")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});
