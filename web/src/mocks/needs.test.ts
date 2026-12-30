// Every state and press of the mocks of «Новое» answers by the contract (test/setup.ts checks each answer).
import type { components } from "../api/schema";
import { type DoneGroup, NEED_KINDS, type NeedKind, needsMock } from "./needs";

type S = components["schemas"];

const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
const call = (method: string, path: string, body?: unknown) =>
  fetch(`${origin}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const page = async (): Promise<S["Needs"]> => (await call("GET", "/needs")).json();
const done = async (query = ""): Promise<S["CatalystDone"]> =>
  (await call("GET", `/catalyst/done${query}`)).json();
const answer = (key: string, choice = "right") => call("POST", `/needs/${key}`, { answer: choice });

const ANSWERED: NeedKind[] = [
  "ask",
  "new_id",
  "folder",
  "file",
  "refuted",
  "two_values",
  "edit",
  "deviation",
  "versions",
  "import",
  "rule",
];

test.each(NEED_KINDS)("the question %s stands alone and is answered where it belongs", async (kind) => {
  needsMock.show(kind);
  const { count, items } = await page();
  expect([count, items.map((row) => row.kind)]).toEqual([1, [kind]]);
  const key = items[0]?.key ?? "";
  const made = await answer(key);
  expect(made.status).toBe(ANSWERED.includes(kind) ? 200 : 400);
  if (!made.ok) return;
  expect((await page()).count).toBe(0);
  const { undo } = (await made.json()) as { undo: string | null };
  expect(undo === null).toBe(kind === "new_id");
  if (!undo) return;
  // a file is a list of its records, however few
  expect(items[0]?.items.length).toBe(kind === "import" ? 3 : 0);
  const undone = kind === "import" ? 3 : 1;
  expect(await (await call("POST", `/needs/answers/${undo}/undo`)).json()).toEqual({ undone, skipped: [] });
  expect((await page()).items[0]?.key).toBe(key);
  expect((await call("POST", `/needs/answers/${undo}/undo`)).status).toBe(409);
});

test("nothing to answer, a server without a connection, a crystal that did not come, no base", async () => {
  needsMock.show("usual");
  expect(await page()).toMatchObject({ count: 0, items: [], failed: [], crystals: [{ unread: 2 }] });
  needsMock.show("offline");
  const { items, crystals } = await page();
  expect(crystals[0]?.offline).toBe(true);
  expect((await answer(items[0]?.key ?? "")).status).toBe(409);
  needsMock.show("crystal");
  expect(await page()).toMatchObject({ crystals: [], failed: [{ name: "Стройка" }] });
  needsMock.show("failed");
  expect((await call("GET", "/needs")).status).toBe(503);
});

test("a crowded page: the rest waits, a group is answered whole or one by one, «Позже» can be cancelled", async () => {
  needsMock.show("crowded");
  const { count, items } = await page();
  expect(count).toBe(items.filter((row) => !row.late).length);
  expect(count).toBeLessThan(items.length);
  const edits = items.find((row) => row.kind === "edit");
  expect(edits?.n).toBe(edits?.items.length);
  await answer(edits?.items[0]?.key ?? "");
  const left = (await page()).items.find((row) => row.kind === "edit");
  expect(left?.n).toBe((edits?.n ?? 0) - 1);

  needsMock.moved = 2;
  const { undo } = (await (await answer(left?.key ?? "")).json()) as { undo: string };
  const back = (await (await call("POST", `/needs/answers/${undo}/undo`)).json()) as S["NeedUndone"];
  expect([back.undone, back.skipped.length]).toEqual([(left?.n ?? 0) - 2, 2]);
  const again = await call("POST", `/needs/answers/${undo}/undo`);
  expect([again.status, (await again.json()).code]).toEqual([409, "changed_since"]);

  // one row of an answered group comes back by itself
  needsMock.show("crowded");
  const whole = (await page()).items.find((row) => row.kind === "file");
  const { undo: all } = (await (await answer(whole?.key ?? "")).json()) as { undo: string };
  const one = { key: whole?.items[0]?.key };
  expect((await call("POST", `/needs/answers/${all}/undo`, one)).status).toBe(200);
  expect((await call("POST", `/needs/answers/${all}/undo`, one)).status).toBe(409);
  expect((await page()).items.filter((row) => row.kind === "file").map((row) => row.key)).toEqual([one.key]);
  needsMock.show("crowded");

  const file = items.find((row) => row.kind === "file")?.key ?? "";
  expect((await call("POST", `/needs/${file}/later`)).status).toBe(200);
  expect((await page()).items.some((row) => row.kind === "file")).toBe(false);
  expect((await call("DELETE", `/needs/${file}/later`)).status).toBe(204);
  expect((await page()).items.some((row) => row.kind === "file")).toBe(true);
});

test("an id that is not mine: «not me» is kept, «confirm» belongs to the profile", async () => {
  needsMock.show("made_on");
  const key = (await page()).items[0]?.key ?? "";
  expect((await answer(key)).status).toBe(400);
  const { undo } = (await (await answer(key, "left")).json()) as { undo: string };
  expect((await page()).count).toBe(0);
  expect((await call("POST", `/needs/answers/${undo}/undo`)).status).toBe(200);
  expect((await page()).items[0]?.key).toBe(key);
});

test("somebody was faster", async () => {
  needsMock.show("ask");
  needsMock.refuse = "already";
  const { items } = await page();
  const refused = await answer(items[0]?.key ?? "", "editor");
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({
    code: "already",
    who: { name: "Ирина Волкова" },
    answer: "right",
  });
});

test("what Catalyst did: groups of a day, their rows, seen and taken back", async () => {
  const { days } = await done();
  const [today, yesterday] = days;
  expect(today?.groups.map((g) => [g.group, g.n])).toEqual([
    ["compared", 41],
    ["no_proof", 12],
    ["linked", 8],
    ["merged", 3],
    ["typos", 2],
    ["tidied", 1],
  ] satisfies [DoneGroup, number][]);
  expect(today?.groups[0]?.rows).toBeNull();
  expect(yesterday?.groups.map((g) => g.rows?.length)).toEqual([2, 1]);
  const linked = (await done(`?day=${today?.day}&group=linked`)).days[0]?.groups[0]?.rows ?? [];
  expect(linked).toHaveLength(8);

  // what he only compared is not in the number of his line
  expect((await page()).done?.fresh).toBe(15);
  expect((await call("POST", "/catalyst/done/seen")).status).toBe(204);
  expect((await page()).done).toEqual({ fresh: 0, any: true });

  await call("POST", "/catalyst/done/undo", { key: linked[0]?.key });
  needsMock.moved = 3;
  const back = await call("POST", "/catalyst/done/undo", {
    day: today?.day,
    group: "linked",
    keys: linked.slice(1).map((row) => row.key),
  });
  const taken = (await back.json()) as S["NeedUndone"];
  expect(taken).toMatchObject({ undone: 4, skipped: [{}, {}, {}] });

  // «Отменить» after it puts them where they were; a verdict has none
  needsMock.moved = 0;
  const put = await call("POST", `/needs/answers/${taken.undo}/undo`);
  expect(await put.json()).toEqual({ undone: 4, skipped: [] });
  const group = `?day=${today?.day}&group=linked`;
  expect((await done(group)).days[0]?.groups[0]?.rows).toEqual(linked.slice(1));
  const verdicts = await call("POST", "/catalyst/done/undo", {
    day: today?.day,
    group: "no_proof",
    expected: 12,
  });
  expect(await verdicts.json()).toMatchObject({ undone: 12, undo: null });
});
