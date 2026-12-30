// Every state and press of the care mocks answers by the contract (test/setup.ts checks each mocked answer).
import type { components } from "../api/schema";
import { type CareState, careMock } from "./care";

type Care = components["schemas"]["DocumentCare"];
type Status = components["schemas"]["CareStatus"];

const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
const get = async (path: string) => (await fetch(`${origin}/api/v1/documents${path}`)).json();
const post = (path: string, body: unknown = {}) =>
  fetch(`${origin}/api/v1/documents${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const care = (): Promise<Care> => get("/care");
const jobs = (): Promise<Status> => get("/care/jobs");
const line = async (code: string) => (await care()).lines.find((l) => l.code === code);
/** A job is found at its half, then ended. */
async function ended(path: string, body?: unknown) {
  expect((await post(path, body)).status).toBe(200);
  expect((await jobs()).jobs.at(-1)?.state).toBe("running");
  return (await jobs()).jobs.at(-1);
}

test.each<[CareState, number]>([
  ["usual", 9],
  ["empty", 0],
  ["waiting", 9],
])("state %s", async (state, count) => {
  careMock.show(state);
  const view = await care();
  expect(view.lines).toHaveLength(count);
  expect(view.checked_at === null).toBe(state === "waiting");
  expect(view.jobs.map((j) => j.state)).toEqual(state === "waiting" ? ["running"] : []);
});

test("the base does not answer", async () => {
  careMock.show("failed");
  expect((await fetch(`${origin}/api/v1/documents/care`)).status).toBe(503);
});

test("a press changes the number it stands at", async () => {
  expect((await ended("/care/cards"))?.done).toBe(1);
  expect(await line("no_card")).toBeUndefined();
  careMock.reset();
  await ended("/care/scans");
  expect(await line("scans")).toBeUndefined();
  careMock.reset();
  expect((await post("/care/extra", { copies: 0, texts: 0 })).status).toBe(409);
  const { copies = 0, texts = 0 } = (await line("extra")) ?? {};
  expect((await ended("/care/extra", { copies, texts }))?.result).toMatchObject({ copies, texts, stay: 0 });
  expect(await line("extra")).toBeUndefined();
});

test("a folder offers a file, «Стоп» and «Продолжить», the removed come back", async () => {
  const found = await ended("/care/find", { paths: ["D:\\Документы"] });
  const offer = found?.result.offers?.[0];
  expect((await post("/find/apply", { ids: [offer?.id] })).status).toBe(200);
  expect(await line("not_found")).toBeUndefined();

  const { id } = (await (await post("/care/look")).json()) as { id: string };
  expect((await (await post(`/jobs/${id}/stop`)).json()).state).toBe("stopped");
  expect((await jobs()).partial).toBe(true);
  expect((await (await post(`/jobs/${id}/continue`)).json()).state).toBe("running");

  const [row] = (await get("?filter=copy")).items;
  expect((await (await post("/remove", { ids: [row.id] })).json()).kept.copies).toBe(1);
  expect((await care()).filters.removed).toBe(1);
  expect((await get("?filter=removed")).items).toHaveLength(1);
  await post("/restore", { ids: [row.id] });
  expect((await care()).filters.removed).toBe(0);
});

test("requests and files that wait are answered", async () => {
  const [asked] = (await line("requests"))?.items ?? [];
  expect((await post(`/requests/${asked?.id}/accept`)).status).toBe(200);
  expect(await line("requests")).toBeUndefined();
  expect(await (await post("/held/save")).json()).toEqual({ saved: 1 });
  expect(await line("no_place")).toBeUndefined();
});
