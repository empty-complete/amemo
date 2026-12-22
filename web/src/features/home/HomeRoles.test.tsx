import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import type { MapModel } from "../map/model";
import { HomeMap } from "./HomeMap";

vi.mock("../map/MapCanvas", async () => {
  const { forwardRef } = await import("react");
  return {
    default: forwardRef(function Fake(p: {
      model: MapModel;
      dim: Set<string>;
      hidden: Set<string>;
      onSelect: (id: string) => void;
    }) {
      // the real renderers keep hidden nodes in the layout but neither draw nor pick them
      return (
        <div>
          {p.model.nodes
            .filter((n) => !p.hidden.has(n.id))
            .map((n) => (
              <button
                key={n.id}
                type="button"
                data-dim={p.dim.has(n.id) || undefined}
                data-author={n.author}
                onClick={() => p.onSelect(n.id)}
              >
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
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  await user.click(await screen.findByRole("button", { name: X }));
  const card = screen.getByRole("region", { name: "Selected record" });
  const role = await within(card).findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Sprout");
  expect(role).toHaveTextContent("Linked to 2 thoughts");
  expect(role).toHaveTextContent("Connects 2 loops");
  expect(role).toHaveTextContent("All authors · only confirmed links count");
  expect(within(card).getByText("Author: an agent")).toBeVisible();
  await user.click(within(role).getByRole("button", { name: "Show loops and paths" }));
  const groups = await within(role).findAllByRole("listitem");
  expect(groups).toHaveLength(2);
  expect(groups[0]).toHaveTextContent(`Path: ${X} → Нагрев корпуса днём`);
  expect(groups[0]).toHaveTextContent("Loop: ");
  expect(groups[0]).toHaveTextContent("4 thoughts");
});

test("a member of a loop and an isolated seed", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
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

test("the author dropdown hides other authors' records on the same layout and scopes the role", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  const author = await screen.findByRole("button", { name: /Whose records/ });
  expect(author).toHaveTextContent("All");
  // the same React Aria menu as the crystal switcher, not a native select
  await user.click(author);
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
    "All",
    "Mine",
    "Agents",
    "Catalyst",
  ]);
  await user.keyboard("{Escape}");
  const pick = async (name: string) => {
    await user.click(screen.getByRole("button", { name: /Whose records/ }));
    await user.click(screen.getByRole("option", { name }));
  };
  expect(await screen.findByText("Memory Map · 10 atoms · 19 links")).toBeVisible();
  await user.click(screen.getByRole("button", { name: X }));
  expect(screen.getByRole("region", { name: "Selected record" })).toBeVisible();
  await pick("Mine");
  expect((router.state.location.search as { author?: string }).author).toBe("mine");
  // the selected AI thought is hidden: neither drawn, nor pickable, nor selected
  expect(screen.queryByRole("button", { name: X })).toBeNull();
  expect(screen.queryByRole("region", { name: "Selected record" })).toBeNull();
  // the visible induced graph: 8 own atoms, the own object, links among them (X's two links and about are gone)
  expect(await screen.findByText("Memory Map · 9 atoms · 16 links")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Нагрев корпуса днём" }));
  // the card's map links walk only the visible induced graph: C's links to X are gone in Mine
  const card = screen.getByRole("region", { name: "Selected record" });
  await user.click(within(card).getByRole("button", { name: /Links · / }));
  expect(within(card).getByText("On this map: 4")).toBeVisible();
  expect(within(card).queryByRole("button", { name: new RegExp(X) })).toBeNull();
  const role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Linked to 2 thoughts");
  expect(role).toHaveTextContent("Mine · only confirmed links count");
  await pick("Agents");
  expect((router.state.location.search as { author?: string }).author).toBe("agents");
  expect(screen.getByRole("button", { name: X })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Нагрев корпуса днём" })).toBeNull();
  // the keeper wrote nothing on this map: every thought is hidden
  await pick("Catalyst");
  expect(screen.queryByRole("button", { name: X })).toBeNull();
  expect(screen.getByText("Catalyst has no notes yet")).toBeVisible();
  await pick("All");
  expect(await screen.findByText("Memory Map · 10 atoms · 19 links")).toBeVisible();
});

test("graph statistics open over the map in plain words", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  const button = await screen.findByRole("button", { name: "Graph statistics" });
  await user.click(button);
  const stats = await screen.findByRole("region", { name: "Graph statistics" });
  // an overlay on the map stage, not a row of the header that would push the map down
  expect(stats.closest(".home__stage")).not.toBeNull();
  expect(stats.closest(".home__head")).toBeNull();
  const value = (term: string) => within(stats).getByText(term).nextElementSibling?.textContent;
  expect(value("Thoughts")).toBe("32");
  expect(value("Confirmed links")).toBe("9");
  expect(value("Without confirmed links")).toBe("24");
  expect(value("Closed loops")).toBe("2");
  expect(value("Not at a loose end")).toBe("7");
  expect(value("In dense knots")).toBe("0");
  expect(value("Bridges between loops")).toBe("1");
  expect(value("AI links awaiting review")).toBe("0");
  expect(stats).toHaveTextContent("All authors · only confirmed links count");
  await user.click(button);
  expect(screen.queryByRole("region", { name: "Graph statistics" })).toBeNull();
});
