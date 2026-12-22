import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/errors";
import { q } from "../api/queries";
import { tagApi } from "../api/queries/tags";
import { db } from "./db";

const VIEW = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test("all tags come once each, by name, under the tags key", async () => {
  const options = q.tagsAll();
  expect(options.queryKey).toEqual(["tags", { all: true }]);
  const all = await new QueryClient().fetchQuery(options);
  expect(all.map((x) => x.tag)).toEqual([...new Set(all.map((x) => x.tag))]);
  expect(all).toContainEqual({ tag: "метео", count: expect.any(Number) });
});

test("a rename changes the records and their bodies", async () => {
  const record = db.records.find((r) => r.ref === VIEW) ?? db.records[0];
  if (record) record.tags = ["метрология"];
  const done = await tagApi.rename("метрология", "metrology");
  expect(done).toMatchObject({ from: "метрология", to: "metrology", merged: false });
  expect(done.changed).toBeGreaterThan(0);
  expect(db.records.some((r) => r.tags?.includes("метрология"))).toBe(false);
  const view = db.views[VIEW] as { payload: { tags?: string[] } } | undefined;
  if (record?.ref === VIEW) expect(view?.payload.tags).toContain("metrology");
});

test("a name that exists in another case is a merge into the tag named in the answer", async () => {
  const [a, b] = db.records;
  if (a) a.tags = ["yfxer"];
  if (b) b.tags = ["Научка"];
  const error = await tagApi.rename("yfxer", "научка").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe("tag_exists");
  expect((error as ApiError).extra.target).toEqual({ tag: "Научка", count: 1, change: 1, stay: 0 });
  const done = await tagApi.rename("yfxer", "Научка", true);
  expect(done).toMatchObject({ to: "Научка", merged: true, changed: 1 });
});
