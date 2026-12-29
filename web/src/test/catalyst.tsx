// Catalyst as the tests of his pages meet him: connected, with the answers of one scene, and what the pages sent.
import { HttpResponse, http } from "msw";
import { type ComponentProps, useState } from "react";
import { vi } from "vitest";
import type { components } from "../api/schema";
import { KeeperSettings } from "../features/keeper/KeeperSettings";
import { type MaintenanceChange, type MaintenanceStatus, passRequest } from "../features/maintenance/api";
import synthetic from "../features/maintenance/synthetic.json";
import { HeadPlace } from "../features/settings/PageHead";
import { resetQueue } from "../features/write/submitQueue";
import { UndoToasts } from "../features/write/UndoToast";
import { type CatalystScene, chatHandlers } from "../mocks/handlers-chat";
import { server } from "../mocks/node";
import { sampleTalk, type Talk } from "../mocks/talk";
import { renderWithApp } from "./render";

/** He is connected (Claude, Opus 5.5) and all is well, unless the scene or the talk says otherwise. Returns what is
 * sent to the service from now on: «PUT /chat/agents» and the body. */
export function catalyst(scene?: CatalystScene, talk: Partial<Talk> = {}) {
  // nothing of the test before: no line, no run that was asked for
  resetQueue();
  passRequest.set(null);
  const sent: [what: string, body: unknown][] = [];
  server.use(
    http.all("*/api/v1/*", async ({ request }) => {
      if (request.method === "GET") return;
      const body = await request.clone().text();
      const path = new URL(request.url).pathname.replace("/api/v1", "");
      sent.push([`${request.method} ${path}`, body ? JSON.parse(body) : null]);
    }),
    ...chatHandlers({ ...sampleTalk(), unanswered: [], jobs: [], ...talk }, scene),
  );
  return sent;
}

/** A model of the person's own that answers in the panel, for the scene of catalyst(). */
export const ownModel = (part: Partial<components["schemas"]["OwnModel"]> = {}) => ({
  address: "http://localhost:11434/v1",
  name: "local:8b",
  hint: null,
  result: "answers" as const,
  checked_at: new Date().toISOString(),
  active: true,
  ...part,
});

/** The background work in a state of its own; what a page changes is kept. Before catalyst(), which writes down what is
 * sent. */
export function working(part: Partial<MaintenanceStatus> = {}, state: keyof typeof synthetic = "idle") {
  const status = {
    ...(structuredClone(synthetic[state]) as unknown as MaintenanceStatus),
    keeper_writes: true,
    auto_merge: true,
    tidies: false,
    ...part,
  };
  server.use(
    http.get("*/api/v1/maintenance", () => HttpResponse.json(status)),
    http.put("*/api/v1/maintenance", async ({ request }) => {
      Object.assign(status, (await request.json()) as MaintenanceChange);
      return HttpResponse.json(status);
    }),
    http.post("*/api/v1/maintenance/run", () => HttpResponse.json(status, { status: 202 })),
    http.post("*/api/v1/maintenance/stop", () => HttpResponse.json(status)),
  );
}

/** The frame of the settings: over the rows of a page there is a place for what the page says and does at its top. */
function Frame(props: ComponentProps<typeof KeeperSettings>) {
  const [head, setHead] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setHead} />
      <HeadPlace value={head}>
        <KeeperSettings {...props} />
      </HeadPlace>
      <UndoToasts />
    </>
  );
}

/** One of his pages alone; without a name the first one. */
export async function catalystPage(page?: string) {
  const ways = { go: vi.fn(), back: vi.fn(), become: vi.fn() };
  return { ...ways, ...(await renderWithApp(<Frame page={page} {...ways} />)) };
}

/** The row of the settings a word stands in. */
export const rowOf = (el: HTMLElement) => el.closest<HTMLElement>(".settings__row, .setitem") ?? el;
