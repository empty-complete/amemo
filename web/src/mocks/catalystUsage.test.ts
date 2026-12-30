import { api } from "../api/client";

const read = async () => (await api.GET("/catalyst/usage")).data;

// the answers are checked against the contract by src/test/setup.ts
test("the sample week adds up, and erasing leaves an empty one", async () => {
  const week = await read();
  const sum = (parts?: { tokens: number }[]) => parts?.reduce((all, part) => all + part.tokens, 0);
  expect(week?.tokens).toBe(890_000);
  expect([sum(week?.days), sum(week?.purposes)]).toEqual([890_000, 890_000]);
  expect((await api.DELETE("/catalyst/usage")).data?.since).toBeNull();
  expect(await read()).toMatchObject({ tokens: 0, purposes: [], results: [], limits: [] });
});
