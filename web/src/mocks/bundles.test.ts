import { api } from "../api/client";
import type { ApiError } from "../api/errors";
import type { components } from "../api/schema";
import { db } from "./db";

type Selection = components["schemas"]["Selection"];
const ref = (n: string) => `atm:0193b7c2-5e1a-7d40-9f2e-0000000000${n}`;
const SENSOR = ref("03"); // the lesson, the term and the value are about it
const VALUE = ref("0b");
const OWN = ref("1e");

const count = async (selection: Selection) =>
  (await api.POST("/bundles/count", { body: { selection } })).data;
const refusal = (body: { selection: Selection }) =>
  api.POST("/bundles/export", { body }).catch((e: unknown) => e) as Promise<ApiError>;

test("the sample counts, refuses and leaves out records as the service does", async () => {
  const about = { projects: [SENSOR] };
  expect(await count(about)).toEqual({ records: 4, outdated: 0, private: 0 });
  const byAgents = await count({ ...about, authors: ["agents"], kinds: ["lesson", "term"] });
  expect(byAgents?.records).toBe(2);
  const sensor = db.views[SENSOR];
  if (sensor) Object.assign(sensor.payload, { scope: { visibility: "private" } });
  expect(await count(about)).toEqual({ records: 3, outdated: 0, private: 1 });

  const body = { selection: { refs: [VALUE, OWN] } };
  const refused = await refusal(body);
  expect(refused.code).toBe("bundle_blocked");
  expect(refused.extra.records).toEqual([expect.objectContaining({ ref: VALUE, why: "private" })]);
  const made = await api.POST("/bundles/export", { body: { ...body, leave_out: true } });
  expect(made.data?.summary).toMatchObject({ counts: { atoms: 1 }, left: refused.extra.records });
  expect((await refusal({ selection: { tags: ["нет такого"] } })).code).toBe("bundle_empty");
});
