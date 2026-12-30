// Every state of the versions mocks answers by the contract (test/setup.ts checks each mocked answer against it).
import { CLOUD_REF, ITEM, LAB, R, VERSIONED, type VersionState, versionsMock } from "./versions";

const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
const get = (path: string) => fetch(`${origin}/api/v1${path}`);
const post = (path: string, body: unknown) =>
  fetch(`${origin}/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const STATES: VersionState[] = [
  "same",
  "newer",
  "mine_newer",
  "apart_clean",
  "apart_same",
  "retired",
  "unknown",
  "gone",
  "own_retired",
  "suggested_mine",
  "suggested_other",
];
const ROLES = ["reader", "member", "admin"] as const;
const enc = encodeURIComponent;

async function everyRoute() {
  const answers = [
    await get(`/records/${enc(VERSIONED)}`),
    await get(`/records/${enc(CLOUD_REF)}/versions`),
    await get(`/records/${enc(VERSIONED)}/versions?at=${R.lab3}`),
    await get(`/records/${enc(VERSIONED)}/versions/compare?from=${R.mine3}&to=${R.lab3}`),
    await post(`/records/${enc(VERSIONED)}/versions/merge/preview`, { with: R.lab3 }),
    await post(`/records/${enc(VERSIONED)}/versions/merge`, {
      with: R.lab3,
      heads: { mine: R.mine3, other: R.lab3 },
      choices: [{ id: "p1", take: "mine" }],
    }),
    await post(`/records/${enc(VERSIONED)}/versions/take`, { revision: R.lab3, head: R.mine3 }),
    await post(`/records/${enc(CLOUD_REF)}/versions/own`, {}),
    await post(`/records/${enc(VERSIONED)}/versions/send/preview`, { crystal: LAB.id }),
    await post(`/records/${enc(VERSIONED)}/versions/send`, {
      crystal: LAB.id,
      digest: "sha256:3f1c",
      head: R.mine3,
    }),
    await post(`/records/${enc(VERSIONED)}/versions/different`, { crystal: LAB.id }),
    await post(`/records/${enc(CLOUD_REF)}/versions/proposals/${ITEM}/preview`, {}),
    await post(`/records/${enc(CLOUD_REF)}/versions/proposals/${ITEM}`, { answer: "branch" }),
    await post("/versions/undo", { changeset: R.mine3 }),
    await get(`/crystals/${LAB.id}/versions`),
    await get(`/records?versions=newer`),
    await get(`/search?q=${enc("влажность")}`),
  ];
  return answers.map((a) => a.status);
}

test.each(STATES)("state %s: every route answers by the contract for every role", async (state) => {
  for (const role of ROLES) {
    versionsMock.state = state;
    versionsMock.role = role;
    const statuses = await everyRoute();
    expect(statuses.every((s) => s < 500)).toBe(true);
  }
});

test("no versions, one revision, no own version, kept, offline and an old server", async () => {
  versionsMock.state = null;
  expect((await (await get(`/records/${enc(VERSIONED)}`)).json()).versions).toBeUndefined();
  versionsMock.single = true;
  expect((await (await get(`/records/${enc(VERSIONED)}/versions`)).json()).nodes).toHaveLength(1);
  versionsMock.ownMissing = true;
  const cloud = await (await get(`/records/${enc(CLOUD_REF)}`)).json();
  expect(cloud.versions.can.own).toBe(true);
  Object.assign(versionsMock, {
    state: "newer",
    single: false,
    kept: true,
    connection: "offline",
    server: "old",
  });
  const view = await (await get(`/records/${enc(VERSIONED)}`)).json();
  expect(view.versions.dot).toBe(true);
  expect(view.versions.send_off).toBe("offline");
  const sent = await post(`/records/${enc(VERSIONED)}/versions/send`, {
    crystal: LAB.id,
    digest: "x",
    head: R.mine3,
  });
  expect(sent.status).toBe(409);
});

test("a service revision is marked and not counted; a version has its shared id and its code", async () => {
  Object.assign(versionsMock, { state: "newer", technical: true });
  const { nodes, shown } = await (await get(`/records/${enc(VERSIONED)}/versions`)).json();
  expect(shown).toBe(R.service);
  expect(nodes[0]).toMatchObject({ id: R.service, wire: R.service, technical: true, current: true });
  expect(R.service.endsWith(nodes[0].code)).toBe(true);
  const view = await (await get(`/records/${enc(VERSIONED)}`)).json();
  expect(view.version_count).toBe(nodes.length - 1);
  expect(view.versions.count).toBe(view.version_count);
});

test("a suggestion is accepted at once while nobody wrote there; a refusal goes back twice", async () => {
  Object.assign(versionsMock, { state: "suggested_other", since: true });
  const waits = async () => {
    const { nodes } = await (await get(`/records/${enc(VERSIONED)}/versions`)).json();
    return nodes.find((n: { id: string }) => n.id === R.proposal);
  };
  const answer = async (item: string, of: string) =>
    await post(`/records/${enc(CLOUD_REF)}/versions/proposals/${item}`, { answer: of });
  expect((await waits()).can).toEqual(["merge", "branch", "take"]);
  const moved = await answer(ITEM, "accept");
  expect([moved.status, (await moved.json()).code]).toEqual([409, "version_moved"]);
  versionsMock.since = false;
  expect((await waits()).can).toEqual(["accept", "branch", "take"]);
  let item = ITEM;
  for (let i = 0; i < 2; i++) {
    await answer(item, "branch");
    expect(await waits()).toMatchObject({ event: { kind: "declined" }, can: ["take", "merge"] });
    const { proposal } = await (await answer(item, "reopen")).json();
    expect(proposal).not.toBe(item);
    expect((await waits()).proposal).toBe(proposal);
    item = proposal;
  }
  expect((await (await answer(item, "accept")).json()).changeset_id).toBeTruthy();
});

test("every version of the pair has a text of its own under its number", async () => {
  versionsMock.state = "suggested_other";
  const text = async (ref: string, n?: number) => {
    const view = await (await get(`/records/${enc(ref)}${n ? `?revision=${n}` : ""}`)).json();
    return view.payload.body.ru as string;
  };
  const all = [
    await text(VERSIONED),
    await text(VERSIONED, 1),
    await text(VERSIONED, 2),
    await text(CLOUD_REF),
    await text(CLOUD_REF, 2),
    await text(CLOUD_REF, 4),
  ];
  expect(new Set(all).size).toBe(all.length);
  expect(await text(VERSIONED, 3)).toBe(all[0]);
  expect(await text(CLOUD_REF, 3)).toBe(all[3]);
});

test("a failure of the next action, a stale stamp and a bulk run with stop", async () => {
  versionsMock.state = "newer";
  for (const code of ["version_moved", "template_check", "person_required"]) {
    versionsMock.fail = code;
    const r = await post(`/records/${enc(VERSIONED)}/versions/take`, { revision: R.lab3, head: R.mine3 });
    expect((await r.json()).code).toBe(code);
  }
  expect((await post(`/crystals/${LAB.id}/versions`, { action: "update", stamp: "old" })).status).toBe(409);
  expect((await post(`/crystals/${LAB.id}/versions`, { action: "update", stamp: "stamp-1" })).status).toBe(
    202,
  );
  expect((await (await get(`/crystals/${LAB.id}/versions`)).json()).running).toBe("update");
  expect((await post(`/crystals/${LAB.id}/versions`, { action: "stop" })).status).toBe(200);
  expect((await post(`/crystals/${LAB.id}/versions`, { action: "later" })).status).toBe(200);
  expect((await (await get(`/crystals/${LAB.id}/versions`)).json()).later).toBe(true);
});
