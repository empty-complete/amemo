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

test("a selected bridge shows its stage, verified neighbours, scope and rule, and the real path on demand", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  await user.click(await screen.findByRole("button", { name: X }));
  const card = screen.getByRole("region", { name: "Selected atom" });
  const role = await within(card).findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Sprout");
  expect(role).toHaveTextContent("2 verified semantic neighbours");
  expect(role).toHaveTextContent("Bridge between 2 cyclic groups");
  expect(role).toHaveTextContent("All authors · rules graph-roles/1");
  expect(within(card).getByText("Author: AI")).toBeVisible();
  await user.click(within(role).getByRole("button", { name: "Show cycles and paths" }));
  const groups = await within(role).findAllByRole("listitem");
  expect(groups).toHaveLength(2);
  expect(groups[0]).toHaveTextContent(`Path: ${X} → Нагрев корпуса днём`);
  expect(groups[0]).toHaveTextContent("Cycle: ");
  expect(groups[0]).toHaveTextContent("4 thoughts");
});

test("a member of a cyclic group and an isolated seed", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  await user.click(await screen.findByRole("button", { name: "Почему датчик врёт ночью" }));
  let role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Tree");
  expect(role).toHaveTextContent("3 verified semantic neighbours");
  expect(role).toHaveTextContent("In a cyclic group of 3 thoughts");
  expect(within(role).queryByRole("button", { name: "Show cycles and paths" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отдельная мысль о питании" }));
  role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("Seed");
  expect(role).toHaveTextContent("No verified semantic neighbours yet");
});

test("All / Mine / AI hides other authors' records on the same layout and scopes the role", async () => {
  const user = userEvent.setup();
  const { router } = await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  const author = await screen.findByRole("radiogroup", { name: "Author" });
  expect(within(author).getByRole("radio", { name: "All" })).toBeChecked();
  expect(await screen.findByText("Memory Map · 9 atoms · 1 object · 19 links")).toBeVisible();
  await user.click(screen.getByRole("button", { name: X }));
  expect(screen.getByRole("region", { name: "Selected atom" })).toBeVisible();
  await user.click(within(author).getByRole("radio", { name: "Mine" }));
  expect((router.state.location.search as { author?: string }).author).toBe("mine");
  // the selected AI thought is hidden: neither drawn, nor pickable, nor selected
  expect(screen.queryByRole("button", { name: X })).toBeNull();
  expect(screen.queryByRole("region", { name: "Selected atom" })).toBeNull();
  // the visible induced graph: 8 own atoms, the own object, links among them (X's two links and about are gone)
  expect(await screen.findByText("Memory Map · 8 atoms · 1 object · 16 links")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Нагрев корпуса днём" }));
  // the card's map links walk only the visible induced graph: C's links to X are gone in Mine
  const card = screen.getByRole("region", { name: "Selected atom" });
  await user.click(within(card).getByRole("button", { name: /Links · / }));
  expect(within(card).getByText("On this map: 4")).toBeVisible();
  expect(within(card).queryByRole("button", { name: new RegExp(X) })).toBeNull();
  const role = await screen.findByRole("group", { name: "Role in the graph" });
  expect(role).toHaveTextContent("2 verified semantic neighbours");
  expect(role).toHaveTextContent("Mine · rules graph-roles/1");
  await user.click(within(author).getByRole("radio", { name: "AI" }));
  expect(screen.getByRole("button", { name: X })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Нагрев корпуса днём" })).toBeNull();
  await user.click(within(author).getByRole("radio", { name: "All" }));
  expect(await screen.findByText("Memory Map · 9 atoms · 1 object · 19 links")).toBeVisible();
});

test("plain vault statistics with precise 2-core and tight-core names", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  await user.click(await screen.findByRole("button", { name: "Graph statistics" }));
  const stats = await screen.findByRole("region", { name: "Graph statistics" });
  const value = (term: string) => within(stats).getByText(term).nextElementSibling?.textContent;
  expect(value("Thoughts")).toBe("32");
  expect(value("Verified neighbour pairs")).toBe("9");
  expect(value("Without verified neighbours")).toBe("24");
  expect(value("Cyclic groups")).toBe("2");
  expect(value("In the 2-core (after peeling leaves)")).toBe("7");
  expect(value("In tight cores")).toBe("0");
  expect(value("Bridges between groups")).toBe("1");
  expect(value("Unreviewed machine pairs (not counted)")).toBe("0");
});
