import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import type { MapModel } from "../map/model";
import { RoleBlock } from "../map/RoleBlock";
import { HomeMap } from "./HomeMap";

vi.mock("../map/MapCanvas", async () => {
  const { forwardRef } = await import("react");
  return {
    default: forwardRef(function Fake(p: {
      model: MapModel;
      hidden: Set<string>;
      onSelect: (id: string) => void;
    }) {
      // the real renderers keep hidden nodes in the layout but neither draw nor pick them
      return (
        <div>
          {p.model.nodes
            .filter((n) => !p.hidden.has(n.id))
            .map((n) => (
              <button key={n.id} type="button" data-author={n.author} onClick={() => p.onSelect(n.id)}>
                {n.label}
              </button>
            ))}
        </div>
      );
    }),
  };
});

beforeEach(async () => {
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});
afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage("ru");
  });
});

const X = "Вывод агента: влажность и температура связаны";

test("a selected bridge shows its stage, confirmed links, scope and the real path on demand", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap project="roles" />, "/?project=roles");
  await user.click(await screen.findByRole("button", { name: X }));
  const card = screen.getByRole("region", { name: "Selected record" });
  const role = await within(card).findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Sprout");
  expect(role).toHaveTextContent("Linked to 2 thoughts");
  expect(role).toHaveTextContent("Connects 2 loops");
  expect(role).toHaveTextContent("All authors · only confirmed links count");
  expect(within(card).getByText("Author: agent")).toBeVisible();
  await user.click(within(role).getByRole("button", { name: "Show loops and paths" }));
  const groups = await within(role).findAllByRole("listitem");
  expect(groups).toHaveLength(2);
  expect(groups[0]).toHaveTextContent(`Path: ${X} → Нагрев корпуса днём`);
  expect(groups[0]).toHaveTextContent("Loop: ");
  expect(groups[0]).toHaveTextContent("4 thoughts");
});

test("a card without a role says nothing of it, one of another author does", async () => {
  const atom = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000ff";
  await renderWithApp(
    <>
      <RoleBlock atom={atom} scope="all" />
      <RoleBlock atom={atom} scope="mine" />
    </>,
  );
  expect(await screen.findByText("Outside the scope Me")).toBeVisible();
  await waitFor(() => expect(screen.getAllByRole("group", { name: "Role in the graph" })).toHaveLength(1));
});

test("a member of a loop and an isolated seed", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap project="roles" />, "/?project=roles");
  await user.click(await screen.findByRole("button", { name: "Почему датчик врёт ночью" }));
  let role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Tree");
  expect(role).toHaveTextContent("Linked to 3 thoughts");
  expect(role).toHaveTextContent("In a loop of 3 thoughts");
  expect(within(role).queryByRole("button", { name: "Show loops and paths" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отдельная мысль о питании" }));
  role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Seed");
  expect(role).toHaveTextContent("No confirmed links yet");
});

test("the author filter hides other authors' records on the same layout and scopes the role", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<HomeMap project="roles" />, "/?project=roles");
  // one of the choices behind «Filters»
  const pick = async (name: string) => {
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.click(await screen.findByRole("button", { name: /Whose records/ }));
    await user.click(await screen.findByRole("option", { name }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  expect(await screen.findByText("10 records · 19 links")).toBeVisible();
  await user.click(screen.getByRole("button", { name: X }));
  expect(screen.getByRole("region", { name: "Selected record" })).toBeVisible();
  await pick("Me");
  expect((router.state.location.search as { author?: string }).author).toBe("mine");
  // the selected thought of an agent is hidden: neither drawn, nor pickable, nor selected
  expect(screen.queryByRole("button", { name: X })).toBeNull();
  expect(screen.queryByRole("region", { name: "Selected record" })).toBeNull();
  // the visible induced graph: 8 own atoms, the own object, links among them (X's two links and about are gone)
  expect(await screen.findByText("Filtered map · 9 records · 16 links")).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove the filter «Me»" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Нагрев корпуса днём" }));
  // the card's map links walk only the visible induced graph: C's links to X are gone in Mine
  const card = screen.getByRole("region", { name: "Selected record" });
  await user.click(within(card).getByRole("button", { name: /Links · / }));
  expect(within(card).getByText("On this map: 4")).toBeVisible();
  expect(within(card).queryByRole("button", { name: new RegExp(X) })).toBeNull();
  const role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Linked to 2 thoughts");
  expect(role).toHaveTextContent("Me · only confirmed links count");
  await pick("Agents");
  expect((router.state.location.search as { author?: string }).author).toBe("agents");
  expect(screen.getByRole("button", { name: X })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Нагрев корпуса днём" })).toBeNull();
  // the keeper wrote nothing on this map: every thought is hidden
  await pick("Catalyst");
  expect(screen.queryByRole("button", { name: X })).toBeNull();
  expect(screen.getByText("Catalyst has no notes yet")).toBeVisible();
  await pick("All");
  expect(await screen.findByText("10 records · 19 links")).toBeVisible();
});
