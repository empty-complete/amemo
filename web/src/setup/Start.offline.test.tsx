import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeviceDraft } from "./bridge";
import { setupI18n } from "./i18n";
import { mockBridge } from "./mock";
import { Start } from "./Start";

vi.mock("./Carousel", () => ({ Carousel: () => null }));

async function stopped(params = "start=paused&fast=1") {
  const bridge = mockBridge(new URLSearchParams(params));
  await setupI18n("en");
  const defaults = await bridge.defaults();
  return { bridge, defaults };
}

test("while amemo is paused two thoughts are saved on the device and read back after reopening", async () => {
  const { bridge, defaults } = await stopped();
  let release!: () => void;
  const real = bridge.drafts.save.bind(bridge.drafts);
  const save = vi
    .spyOn(bridge.drafts, "save")
    .mockImplementationOnce(
      (d) => new Promise<DeviceDraft>((done) => (release = () => void real(d).then(done))),
    );
  const view = render(<Start bridge={bridge} defaults={defaults} />);
  const panel = await screen.findByRole("region", { name: "Write while amemo is stopped" });
  const field = within(panel).getByRole("textbox", { name: "Thought" });
  const first = "First line\n\n  indented paragraph, #tag @who https://example.org  ";
  fireEvent.change(field, { target: { value: first } });
  const button = within(panel).getByRole("button", { name: "Save" });
  const status = within(panel).getByRole("status");
  expect(status).toBeEmptyDOMElement();
  expect(button).toHaveClass("button--outline");
  await userEvent.click(button);
  expect(status).toHaveTextContent("Saving…");
  expect(button).toHaveAccessibleName("Saving…");
  expect(button).toBeDisabled();
  expect(within(panel).getByRole("button", { name: "New draft" })).toBeDisabled();
  release();
  expect(await within(panel).findByRole("button", { name: "Saved" })).toBeDisabled();
  expect(status).toHaveTextContent("Saved");
  expect(within(panel).queryByRole("list")).toBeNull();
  const id1 = save.mock.calls[0]?.[0].id;
  expect(id1).toMatch(/^[0-9a-f]{32}$/);
  expect(save.mock.calls[0]?.[0]).toMatchObject({ text: first, slot: "en", about: null });

  await userEvent.click(within(panel).getByRole("button", { name: "New draft" }));
  expect(field).toHaveFocus();
  expect(field).toHaveValue("");
  expect(await within(panel).findByRole("button", { name: "First line" })).toBeVisible();
  expect(within(panel).queryByText(/Goes to memory/)).toBeNull();
  fireEvent.change(field, { target: { value: "Вторая мысль" } });
  await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
  expect(await within(panel).findByRole("button", { name: "Saved" })).toBeDisabled();
  expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
  expect(save.mock.calls[1]?.[0].id).not.toBe(id1);
  expect(save.mock.calls[1]?.[0].slot).toBe("ru");

  view.unmount();
  render(<Start bridge={bridge} defaults={defaults} />);
  const again = await screen.findByRole("region", { name: "Write while amemo is stopped" });
  const list = await within(again).findByRole("list", { name: "Drafts on this device" });
  await waitFor(() => expect(within(list).getAllByRole("button")).toHaveLength(2));
  within(list).getByRole("button", { name: "First line" }).focus();
  await userEvent.keyboard("{Enter}");
  const reopened = within(again).getByRole("textbox", { name: "Thought" });
  expect(reopened).toHaveFocus();
  expect(reopened).toHaveValue(first);
  expect(within(again).getByRole("button", { name: "Saved" })).toBeDisabled();
  expect(within(list).queryByRole("button", { name: "First line" })).toBeNull();
  expect(within(list).getByRole("button", { name: "Вторая мысль" })).toBeVisible();
});

test("a completed save acknowledges only the exact text sent to the device", async () => {
  const { bridge, defaults } = await stopped();
  const real = bridge.drafts.save.bind(bridge.drafts);
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  const save = vi.spyOn(bridge.drafts, "save").mockImplementationOnce(async (d) => {
    await pending;
    return real(d);
  });
  render(<Start bridge={bridge} defaults={defaults} />);
  const panel = await screen.findByRole("region", { name: "Write while amemo is stopped" });
  const field = within(panel).getByRole("textbox");
  const button = within(panel).getByRole("button", { name: "Save" });
  fireEvent.change(field, { target: { value: "First version" } });
  await userEvent.click(button);
  fireEvent.change(field, { target: { value: "Still writing" } });
  await act(async () => {
    release();
    await save.mock.results[0]?.value;
  });
  expect(button).toHaveAccessibleName("Save");
  expect(button).toBeEnabled();
  await userEvent.click(button);
  expect(await within(panel).findByRole("button", { name: "Saved" })).toBeDisabled();
  expect(save.mock.calls[1]?.[0]).toMatchObject({ text: "Still writing", id: save.mock.calls[0]?.[0].id });
  fireEvent.change(field, { target: { value: "Still writing!" } });
  expect(within(panel).getByRole("status")).toBeEmptyDOMElement();
  expect(button).toHaveAccessibleName("Save");
  expect(button).toBeEnabled();
});

test("a failed device write keeps the text and offers Retry", async () => {
  const { bridge, defaults } = await stopped("start=1&fail=start&fast=1");
  vi.spyOn(bridge.drafts, "save").mockRejectedValueOnce("disk full");
  render(<Start bridge={bridge} defaults={defaults} />);
  const panel = await screen.findByRole("region", { name: "Write while amemo is stopped" });
  const field = within(panel).getByRole("textbox", { name: "Thought" });
  fireEvent.change(field, { target: { value: "Keep me" } });
  await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
  const alert = await within(panel).findByRole("alert");
  expect(alert).toHaveTextContent("disk full");
  expect(field).toHaveValue("Keep me");
  await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await within(panel).findByRole("button", { name: "Saved" })).toBeDisabled();
});

test("the panel is not offered while amemo is starting", async () => {
  const { bridge, defaults } = await stopped("start=1&freeze=start&fast=1");
  render(<Start bridge={bridge} defaults={defaults} />);
  await screen.findByRole("heading", { name: "amemo is starting" });
  expect(screen.queryByRole("region", { name: "Write while amemo is stopped" })).toBeNull();
});

test("a text half-typed in the app is saved in its place as a thought, no longer as a draft", async () => {
  const { bridge, defaults } = await stopped();
  const id = "6".repeat(32);
  const updated = "2026-12-27T00:00:00.000Z";
  const half = { v: 1 as const, id, text: "Half a thought", slot: "en" as const, about: null, updated };
  vi.spyOn(bridge.drafts, "list").mockResolvedValue([
    { ...half, typing: true, vault: "a", file: `${id}.json`, state: "typing" },
  ]);
  const save = vi.spyOn(bridge.drafts, "save");
  render(<Start bridge={bridge} defaults={defaults} />);
  const panel = await screen.findByRole("region", { name: "Write while amemo is stopped" });
  expect(await within(panel).findByText("Unfinished, stays a draft")).toBeVisible();
  await userEvent.click(within(panel).getByRole("button", { name: "Half a thought" }));
  await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0]?.[0]).toEqual({ id, text: "Half a thought", slot: "en", about: null });
});

test("held and foreign drafts show their state; a held one is recovered as a new draft", async () => {
  const { bridge, defaults } = await stopped();
  const base = { v: 1 as const, slot: "en" as const, about: null, updated: "2026-12-04T00:00:00.000Z" };
  const heldId = "9".repeat(32);
  vi.spyOn(bridge.drafts, "list").mockResolvedValue([
    {
      ...base,
      id: heldId,
      text: "Kept after a key clash",
      about: "ent:0193b7c2-5e1a-7d40-9f2e-000000000003",
      slot: "ru",
      vault: "a",
      file: `held/${heldId}.0000abcd.json`,
      state: "conflict",
    },
    { ...base, id: heldId, text: "Different version", file: `${heldId}.json`, state: "pending" },
    {
      ...base,
      id: "8".repeat(32),
      text: "From another vault",
      vault: "b",
      file: `${"8".repeat(32)}.json`,
      state: "other_vault",
    },
    {
      ...base,
      id: "7".repeat(32),
      text: "Secret <private>x</private>",
      vault: "a",
      file: `${"7".repeat(32)}.json`,
      state: "private",
    },
  ]);
  const save = vi.spyOn(bridge.drafts, "save");
  render(<Start bridge={bridge} defaults={defaults} />);
  const panel = await screen.findByRole("region", { name: "Write while amemo is stopped" });
  const list = await within(panel).findByRole("list", { name: "Drafts on this device" });
  expect(within(list).getByText("Needs your decision")).toBeVisible();
  expect(within(list).getByText("Belongs to another crystal")).toBeVisible();
  expect(within(list).getByText("Private, stays on this device")).toBeVisible();
  await userEvent.click(within(list).getByRole("button", { name: /Kept after a key clash/ }));
  expect(within(panel).getByRole("textbox", { name: "Thought" })).toHaveValue("Kept after a key clash");
  expect(within(list).queryByRole("button", { name: /Kept after a key clash/ })).toBeNull();
  expect(within(list).getByRole("button", { name: "Different version" })).toBeVisible();
  expect(within(panel).getByText("Needs your decision")).toBeVisible();
  await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0]?.[0].id).not.toBe(heldId);
  expect(save.mock.calls[0]?.[0].id).toMatch(/^[0-9a-f]{32}$/);
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    slot: "ru",
    about: "ent:0193b7c2-5e1a-7d40-9f2e-000000000003",
  });
});
