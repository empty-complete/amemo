// Every state and press of the autobackup mock answers by the contract (test/setup.ts checks each mocked answer).
import type { components } from "../api/schema";
import { type AutobackupState, autobackupMock } from "./autobackup";

type View = components["schemas"]["Autobackup"];

const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
const address = `${origin}/api/v1/autobackup`;
const get = async (): Promise<View> => (await fetch(address)).json();
const run = () => fetch(`${address}/run`, { method: "POST" });
const put = (body: Partial<View>) =>
  fetch(address, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test.each<[AutobackupState, View["state"]]>([
  ["off", "idle"],
  ["paused", "idle"],
  ["idle", "idle"],
  ["running", "running"],
  ["away", "failed"],
  ["full", "failed"],
  ["no_right", "failed"],
  ["check", "failed"],
  ["full_here", "failed"],
  ["store", "failed"],
  ["database", "failed"],
  ["no_tool", "failed"],
  ["not_written", "failed"],
])("state %s", async (shown, state) => {
  autobackupMock.show(shown);
  const view = await get();
  expect(view.state).toBe(state);
  expect(view.reason).toBe(state === "failed" ? shown : null);
  expect(view.name !== null).toBe(shown === "store");
  expect([view.on, view.folder !== null]).toEqual([shown !== "off" && shown !== "paused", shown !== "off"]);
});

test("turned on with a folder, it makes the first copy at once", async () => {
  expect((await run()).status).toBe(409);
  expect((await put({ on: true })).status).toBe(409);
  autobackupMock.refuse = "no_right";
  expect((await (await put({ on: true, folder: "D:\\Бэкапы" })).json()).code).toBe("no_right");
  expect((await get()).folder).toBeNull();

  autobackupMock.refuse = null;
  expect((await (await put({ on: true, folder: "D:\\Бэкапы" })).json()).state).toBe("running");
  expect((await get()).state).toBe("running");
  const made = await get();
  expect([made.state, made.last !== null]).toEqual(["idle", true]);
});

test("a press may fail, the numbers change nothing else, the switch forgets the failure", async () => {
  autobackupMock.show("idle");
  autobackupMock.ends = "full";
  expect((await run()).status).toBe(202);
  await get();
  expect((await get()).reason).toBe("full");
  expect((await (await put({ keep: 30, every: "week" })).json()).reason).toBe("full");
  expect(await (await put({ on: false })).json()).toMatchObject({
    on: false,
    every: "week",
    keep: 30,
    state: "idle",
    reason: null,
  });
});
