import { api } from "../api/client";
import type { ApiError } from "../api/errors";
import { chatHandlers } from "./handlers-chat";
import { server } from "./node";
import { sampleTalk } from "./talk";

// the answers are checked against the contract by src/test/setup.ts
test("the sample talk has themes, one order of time and a question in work that can be stopped", async () => {
  server.use(...chatHandlers(sampleTalk()));
  const asking = (await api.GET("/chat/agents")).data?.asking;
  expect(asking).toMatchObject({ state: "working", stage: "searching" });
  const { id = "", thread = "" } = asking ?? {};
  const read = async () => {
    const params = { path: { slot: "linker" as const }, query: { profile: "", thread } };
    return (await api.GET("/chat/conversations/{slot}", { params })).data;
  };
  const talk = await read();
  const jobs = await api.POST("/catalyst/dialogue/threads/{thread}", {
    params: { path: { thread } },
    body: {},
  });
  const themes = new Set(talk?.turns.map((turn) => turn.theme));
  expect([...themes]).toEqual([null, "Погрешности датчиков", "Обмерзание В-2", "Мачта"]);
  expect(talk?.unanswered?.map((q) => q.state)).toEqual(["interrupted", "failed", "stopped", "working"]);
  const all = [...(talk?.turns ?? []), ...(talk?.unanswered ?? []), ...(jobs.data?.items ?? [])];
  const times = all.map((item) => item.created_at ?? "").sort();
  expect(new Set(times).size).toBe(11);
  expect(times.at(-1)).toBe(asking?.created_at);

  const path = { slot: "linker" as const };
  const ask = () =>
    api.POST("/chat/conversations/{slot}", {
      params: { path },
      body: { profile: "", client_key: crypto.randomUUID(), message: "А ещё?" },
    });
  const busy = await ask().catch((e: unknown) => e as ApiError);
  expect(busy).toMatchObject({ code: "chat_busy", extra: { thread, thread_title: talk?.thread?.title } });
  const stop = () =>
    api.POST("/chat/conversations/{slot}/stop", { params: { path }, body: { client_key: id } });
  expect((await stop()).data).toEqual({ stopped: true });
  expect((await stop()).data).toEqual({ stopped: false });
  expect((await read())?.unanswered?.at(-1)).toMatchObject({ id, state: "stopped", stage: null });
  expect((await ask()).data?.question).toBe("А ещё?");
});

test("the first agent turns the background work on, unless the person turned it off", async () => {
  server.use(...chatHandlers());
  const put = async (profile: string | null, process_new?: boolean) =>
    (await api.PUT("/chat/agents", { body: { slot: "linker", profile, process_new } })).data?.enabled;
  const opus = "claude-code:claude-opus-5-5";
  expect(await put(opus)).toBe(true);
  expect(await put(opus, false)).toBe(false);
  await put(null);
  expect(await put(opus)).toBe(false);
});
