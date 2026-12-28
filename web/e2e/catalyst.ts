// Catalyst in the mock application: nobody is connected there, so a test that asks him connects him first.
import type { Page } from "@playwright/test";

type Asked = { message: string; seen?: string[] };
type Watched = Window & { asked?: Asked[] };

/** He can answer, and the questions that go to him are kept. Called before the page is opened. */
export const connected = (page: Page) =>
  page.addInitScript(() => {
    const real = window.fetch;
    const asked: Asked[] = [];
    (window as Watched).asked = asked;
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
      const method = (input instanceof Request ? input.method : init?.method) ?? "GET";
      if (method === "POST" && url.pathname === "/api/v1/chat/conversations/linker")
        asked.push(input instanceof Request ? await input.clone().json() : JSON.parse(String(init?.body)));
      const reply = await real(input, init);
      if (method !== "GET" || url.pathname !== "/api/v1/chat/agents") return reply;
      const body = (await reply.json()) as { agents: { slot: string }[] };
      const his = {
        connected: true,
        available: true,
        client: "claude-code",
        model: "claude-opus-5-5",
        reason: null,
      };
      const agents = body.agents.map((agent) => (agent.slot === "linker" ? { ...agent, ...his } : agent));
      return Response.json({ ...body, activity: { state: "idle", reason: null }, agents });
    };
  });

export const questions = (page: Page) => page.evaluate(() => (window as Watched).asked ?? []);
