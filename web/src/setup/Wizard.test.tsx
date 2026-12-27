import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Choices } from "./bridge";
import { setupI18n } from "./i18n";
import { mockBridge } from "./mock";
import { Wizard } from "./Wizard";

vi.mock("./Carousel", () => ({ Carousel: () => null }));

/** The wizard opened on the step of programs; the answer — what it asks to install. */
async function programs(query: string) {
  const bridge = mockBridge(new URLSearchParams(`fast=1&${query}`));
  const asked: Choices[] = [];
  const install = bridge.install;
  bridge.install = (choices, onProgress) => {
    asked.push(choices);
    return install(choices, onProgress);
  };
  await setupI18n("en");
  const defaults = await bridge.defaults();
  window.history.replaceState(null, "", "?step=agents");
  render(<Wizard bridge={bridge} defaults={defaults} />);
  window.history.replaceState(null, "", "/");
  return asked;
}

test("only the programs of this computer are offered, and a connected one says so and stays", async () => {
  const user = userEvent.setup();
  const asked = await programs("left=1");
  const names = screen.getAllByRole("listitem").filter((row) => row.querySelector("input"));
  expect(names.map((row) => row.textContent?.trim())).toEqual([
    "Claude Code connected",
    "Claude",
    "Codex",
    "Cursor",
  ]);
  expect(screen.getByRole("checkbox", { name: /Claude Code/ })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "Codex" }));
  await user.click(screen.getByRole("button", { name: "Install" }));

  // no step after the installation asks for anything more, and the program that refused is named
  expect(await screen.findByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(asked.map((c) => c.agents)).toEqual([["claude-code", "claude-desktop", "cursor"]]);
  expect(screen.getByText("Not connected: Cursor. Connect in Settings.")).toBeVisible();
  expect(screen.getByText("Restart the programs that are open now.")).toBeVisible();
  // the last screen asks one thing
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.getByRole("checkbox", { name: "Start when I sign in to Windows" })).toBeChecked();
});

test("without programs there is nothing to tick and nothing to restart", async () => {
  const user = userEvent.setup();
  const asked = await programs("none=1");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText("No programs found. Connect them later in Settings.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Install" }));
  expect(await screen.findByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(asked.map((c) => c.agents)).toEqual([[]]);
  expect(screen.queryByText(/Restart/)).toBeNull();
});
