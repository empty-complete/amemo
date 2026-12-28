// «Не вошло: 1» under the line of a shared text: the values that gave way, and the press that takes one of them.
import { fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithApp } from "../../test/render";
import type { SharedText } from "./collab";
import { Left } from "./Left";

const room = (over: Partial<SharedText>) =>
  ({
    state: "open",
    left: [],
    aside: {},
    fields: {},
    choose: vi.fn(async () => true),
    ...over,
  }) as unknown as SharedText;

it("nothing was left out: nothing stands there", async () => {
  await renderWithApp(
    <>
      <Left shared={room({})} />
      <p>текст</p>
    </>,
  );
  expect(await screen.findByText("текст")).toBeInTheDocument();
  expect(document.querySelector(".together-left")).toBeNull();
});

it("the value now is marked, a press on a row acts at once (spec-28 live-2)", async () => {
  const shared = room({
    fields: { label: { ru: "Общее" } },
    left: [{ field: "label", revision: 6, by: "b", name: "Борис", value: { ru: "Борино" } }],
  });
  await renderWithApp(<Left shared={shared} />);
  const show = await screen.findByRole("button", { name: "Показать" });
  expect(screen.queryByText("Борино")).toBeNull();
  fireEvent.click(show);
  expect(screen.getByRole("radiogroup", { name: "Выберите: заголовок" })).toBeTruthy();
  expect(screen.getByRole("radio", { checked: true })).toBe(screen.getByRole("radio", { name: /Общее/ }));
  fireEvent.click(screen.getByRole("radio", { name: /^Борино\s*Борис$/ }));
  expect(shared.choose).toHaveBeenLastCalledWith("label", { ru: "Борино" });
  // the marked one can be pressed too: the value stays, and the field leaves the list
  fireEvent.click(screen.getByRole("radio", { name: /^Общее\s*Сейчас$/ }));
  expect(shared.choose).toHaveBeenLastCalledWith("label", { ru: "Общее" });
  expect(shared.choose).toHaveBeenCalledTimes(2);
});

it("an own value that gave way is shown at once, as «Моё» (spec-28 live-2)", async () => {
  const shared = room({ fields: { label: { ru: "Борино" } }, aside: { label: { ru: "Аннино" } } });
  await renderWithApp(<Left shared={shared} />);
  expect(await screen.findByText("Не вошло: 1")).toBeTruthy();
  expect(screen.getByRole("radio", { name: /^Борино\s*Сейчас$/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /^Аннино\s*Моё$/ }));
  expect(shared.choose).toHaveBeenCalledWith("label", { ru: "Аннино" });
});

it("out of the room the values are there to read, none can be pressed", async () => {
  await renderWithApp(<Left shared={room({ state: "offline", aside: { label: { ru: "Аннино" } } })} />);
  expect(await screen.findByRole("radio", { name: /^—\s*Сейчас$/ })).toBeDisabled();
  expect(screen.getByRole("radio", { name: /^Аннино\s*Моё$/ })).toBeDisabled();
  expect(screen.queryByText(/^Выберите/)).toBeNull(); // there is nothing to press
});

it("a server that names the field alone: the version it stands in, no values", async () => {
  await renderWithApp(<Left shared={room({ left: [{ field: "label", revision: 6 }] })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Показать" }));
  expect(screen.getByText(/^Заголовок · /)).toHaveTextContent("6");
  expect(screen.queryByRole("radio")).toBeNull();
});
