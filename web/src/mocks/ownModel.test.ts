import { api } from "../api/client";
import { type CatalystScene, chatHandlers } from "./handlers-chat";
import { server } from "./node";

test("the scene chooses a checked panel model and keeps the background client", async () => {
  const scene: CatalystScene = { result: "no_search", models: ["local:8b"] };
  server.use(...chatHandlers(undefined, scene));
  const path = "/chat/own-model";
  const check = "/chat/own-model/check";
  const agent = async () => (await api.GET("/chat/agents")).data?.agents[0];
  const body = { address: "http://localhost:11434/v1", name: "local:8b", key: "test-key-1234" };
  await api.PUT("/chat/agents", { body: { slot: "linker", profile: "codex:gpt-5.4" } });
  expect((await api.GET(path)).data?.model).toBeNull();
  expect((await api.POST(check, { body })).data).toMatchObject(scene);
  await expect(api.PUT(path, { body: { ...body, key: "" } })).rejects.toMatchObject({
    code: "own_not_checked",
  });
  const saved = (await api.PUT(path, { body })).data?.model;
  expect(saved).toMatchObject({ hint: "…1234", active: true, result: "no_search" });
  expect(saved).not.toHaveProperty("key");
  expect(await agent()).toMatchObject({ client: "own", model: body.name, pictures: false });
  const background = { slot: "linker", profile: "codex:gpt-5.4", background: true } as const;
  await api.PUT("/chat/agents", { body: background });
  expect(await agent()).toMatchObject({ client: "own", model: body.name });
  const activity = async () => (await api.GET("/chat/agents")).data?.activity;
  const profile = "codex:gpt-5.4";
  scene.pass = { profile, state: "background_error", reason: "auth_required" };
  expect(await activity()).toEqual({ state: "background_error", reason: "auth_required" });
  scene.pass = { profile, state: "organizing" };
  expect((await activity())?.state).toBe("organizing");
  scene.pass = { profile: "own:local:8b", state: "reviewing" };
  expect((await activity())?.state).toBe("idle");
  const ask = await api.POST("/chat/conversations/{slot}", {
    params: { path: { slot: "linker" } },
    body: { profile: "own:local:8b", client_key: crypto.randomUUID(), message: "Hello" },
  });
  expect(ask.data?.without_search).toBe(true);
  const reviewer = { slot: "reviewer", profile: "codex:gpt-5.4" } as const;
  await api.PUT("/chat/agents", { body: reviewer });
  const review = await api.POST("/chat/conversations/{slot}", {
    params: { path: { slot: reviewer.slot } },
    body: { profile: reviewer.profile, client_key: crypto.randomUUID(), message: "Hello" },
  });
  expect(review.data).not.toHaveProperty("without_search");
  scene.result = "silent";
  expect((await api.POST(check, { body })).data?.result).toBe("silent");
  await expect(api.PUT(path, { body })).rejects.toMatchObject({ code: "own_not_checked" });
  expect((await api.DELETE(path)).data?.model).toBeNull();
  expect(await agent()).toMatchObject({ client: "codex", model: "gpt-5.4" });
});
