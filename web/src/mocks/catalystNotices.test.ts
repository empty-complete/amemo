import { api } from "../api/client";
import type { NoticeAnswer } from "./catalystNotices";

const say = async (id: string, answer: NoticeAnswer) =>
  (await api.POST("/catalyst/notices/{id}", { params: { path: { id } }, body: { answer } })).data;

// the answers are checked against the contract by src/test/setup.ts
test("one thing is said at a time, and an agreed offer is kept until it is undone", async () => {
  const first = (await api.GET("/catalyst/notices")).data?.open;
  expect(first?.kind).toBe("defaults");
  const offer = (await say(first?.id ?? "", "yes"))?.open;
  expect(offer?.kind).toBe("links");
  expect(await say(offer?.id ?? "", "yes")).toMatchObject({ open: null, agreed: [{ kind: "links" }] });
  expect(await say(offer?.id ?? "", "undo")).toMatchObject({ open: null, agreed: [] });
  expect(await say(offer?.id ?? "", "back")).toMatchObject({ open: { id: offer?.id }, agreed: [] });
});
