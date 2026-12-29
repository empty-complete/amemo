import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Choices } from "./bridge";
import { setupI18n } from "./i18n";
import { mockBridge } from "./mock";
import { Wizard } from "./Wizard";

vi.mock("./Carousel", () => ({ Carousel: () => null }));

/** The wizard opened on a step; the answer — its bridge and what it asks to install. */
async function open(step: string, query: string) {
  const bridge = mockBridge(new URLSearchParams(`fast=1&${query}`));
  const asked: Choices[] = [];
  const install = bridge.install;
  bridge.install = (choices, onProgress) => {
    asked.push(choices);
    return install(choices, onProgress);
  };
  await setupI18n("en");
  const defaults = await bridge.defaults();
  window.history.replaceState(null, "", `?step=${step}`);
  render(<Wizard bridge={bridge} defaults={defaults} />);
  window.history.replaceState(null, "", "/");
  return { bridge, asked };
}

const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

test("Orca can be skipped even after it asks for permission, without granting access", async () => {
  const { bridge } = await open("orca", "orca=1");
  const install = vi.spyOn(bridge, "installOrca");
  expect(screen.getByRole("button", { name: "Connect" })).toHaveClass("button--primary");
  expect(screen.getByRole("button", { name: "Skip" })).toHaveClass("button--outline");
  await press("Connect");
  expect(await screen.findByRole("button", { name: "Allow" })).toHaveClass("button--primary");
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  await press("Skip");
  expect(screen.getByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(install.mock.calls).toEqual([[null]]);
});

test("only the apps of this computer are offered, and a connected one says so and stays", async () => {
  const user = userEvent.setup();
  const { asked } = await open("agents", "left=1");
  const names = screen.getAllByRole("listitem").filter((row) => row.querySelector("input"));
  expect(names.map((row) => row.textContent?.trim())).toEqual([
    "Claude Code connected",
    "Claude on the computer",
    "ChatGPT and Codex",
    "Cursor",
  ]);
  expect(screen.getByRole("checkbox", { name: /Claude Code/ })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "ChatGPT and Codex" }));
  await user.click(screen.getByRole("button", { name: "Install" }));

  // no step after the installation asks for anything more, and the program that refused is named
  expect(await screen.findByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(asked.map((c) => c.agents)).toEqual([["claude-code", "claude-desktop", "cursor"]]);
  expect(screen.getByText("Not connected: Cursor. Connect in Settings.")).toBeVisible();
  expect(screen.getByText("Restart the apps that are open now.")).toBeVisible();
  // the last screen asks one thing
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.getByRole("checkbox", { name: "Start when I sign in to Windows" })).toBeChecked();
});

test("without apps there is nothing to tick and nothing to restart", async () => {
  const user = userEvent.setup();
  const { asked } = await open("agents", "none=1");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText("No apps found. Connect them later in Settings.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Install" }));
  expect(await screen.findByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(asked.map((c) => c.agents)).toEqual([[]]);
  expect(screen.queryByText(/Restart/)).toBeNull();
});

test("the download keeps the rate and routine stage states for screen readers", async () => {
  await open("install", "freeze=download");
  expect(await screen.findByText("180 MB of 420 MB · 13 s left")).toBeVisible();
  expect(screen.getByText("18 MB/s")).toHaveClass("sr-only");
  expect(screen.getByText("running")).toHaveClass("sr-only");
  for (const waiting of screen.getAllByText("waiting")) expect(waiting).toHaveClass("sr-only");
});

test("a crystal begins with the chosen backup, and nothing goes on before it is read", async () => {
  const { bridge, asked } = await open("data", "");
  let answer = () => {};
  const answered = new Promise<void>((done) => {
    answer = done;
  });
  const look = bridge.checkBackup;
  bridge.checkBackup = async (path) => {
    await answered;
    return look(path);
  };
  const next = screen.getByRole("button", { name: "Next" });
  await waitFor(() => expect(next).toBeEnabled());
  await press("Restore from a backup");
  expect(next).toBeDisabled(); // else a new crystal would begin without a word
  answer();
  expect(await screen.findByRole("status")).toHaveTextContent("Backup of 26 December, 21:40");
  expect(screen.getByText("212 GB free, about 1.7 GB needed")).toBeVisible(); // the backup counts too
  await press("Next");
  await press("Next");
  await press("Install");
  expect(await screen.findByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(asked.map((c) => c.restore)).toEqual(["D:\\amemo-1"]);
});

test("the person can change their mind about the backup", async () => {
  await open("data", "");
  await press("Restore from a backup");
  await screen.findByRole("status");
  await press("Do not restore");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "Restore from a backup" })).toBeVisible();
});

test("a folder beside the one amemo is set up in does not go on, and that one is a press away", async () => {
  const { bridge } = await open("data", "");
  const own = "C:\\Users\\anna\\amemo-data";
  const look = bridge.checkFolder;
  bridge.checkFolder = async (path) => ({ ...(await look(path)), installed: path === own ? null : own });
  await press("Choose…");
  expect(await screen.findByRole("alert")).toHaveTextContent("amemo is already set up in another folder.");
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await press(`Use ${own}`);
  await waitFor(() => expect(screen.getByRole("button", { name: "Next" })).toBeEnabled());
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each([
  ["none", "No backup in this folder"],
  ["taken", "There is a crystal here already"],
])("a backup that is not taken says why in its place, and the step goes on: %s", async (why, words) => {
  const { asked } = await open("data", `backup=${why}`);
  await press("Restore from a backup");
  if (why === "taken") {
    // only the installation can see it, and it comes back to the step of the folder
    await screen.findByRole("status");
    await press("Next");
    await press("Next");
    await press("Install");
  }
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(words);
  expect(alert.previousElementSibling).toBe(screen.getByRole("button", { name: "Restore from a backup" }));
  expect(alert.querySelector('.wz__mark[data-state="failed"]')).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Where to keep the crystal" })).toBeVisible();
  await press("Next");
  await press("Next");
  await press("Install");
  expect(await screen.findByRole("heading", { name: "amemo is ready" })).toBeVisible();
  expect(asked.map((c) => c.restore)).toEqual(why === "taken" ? ["D:\\amemo-1", null] : [null]);
});
