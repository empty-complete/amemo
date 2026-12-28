import { delay, HttpResponse, http } from "msw";
import fixture from "./fixtures/updates.json";

type Status = Omit<typeof fixture, "latest" | "checked_at" | "rolled_back"> & {
  latest: { version: string; url: string | null } | null;
  checked_at: string | null;
  rolled_back: { version: string; reason: string; by: "app" | "service" } | null;
  /** the Windows app updates the service itself: the switch does not act here */
  auto_locked?: boolean;
  can_restart?: boolean;
};

/** Обновления (U3): состояние живёт в памяти мока; установка — «в фоне», через мгновение ready. */
let st: Status = structuredClone(fixture);
export const resetUpdates = (over: Partial<Status> = {}) => {
  st = { ...structuredClone(fixture), ...over };
};

const problem = (code: string, title: string, detail: string) =>
  HttpResponse.json(
    { type: "about:blank", title, status: 409, detail, code },
    { status: 409, headers: { "content-type": "application/problem+json" } },
  );

export const handlersU = [
  http.get("/api/v1/updates", () => HttpResponse.json(st)),
  http.put("/api/v1/updates", async ({ request }) => {
    const { auto } = (await request.json()) as { auto: boolean };
    st = { ...st, auto };
    return HttpResponse.json(st);
  }),
  http.post("/api/v1/updates/check", async () => {
    await delay(150);
    st = { ...st, checked_at: new Date().toISOString() };
    return HttpResponse.json(st);
  }),
  http.post("/api/v1/updates/install", () => {
    if (st.state === "installing")
      return problem("update_busy", "Update in progress", "An update is already being installed.");
    if (!st.latest)
      return problem(
        "no_update",
        "No updates",
        "No updates available. Run amemo update check to check again.",
      );
    const to = st.latest.version;
    st = { ...st, state: "installing", message: `Installing ${to}.` };
    setTimeout(() => {
      st = {
        ...st,
        state: "ready",
        can_restart: true,
        message: `Update ${to} installed. The service will restart when idle.`,
      };
    }, 600);
    return HttpResponse.json(st, { status: 202 });
  }),
  http.post("/api/v1/updates/restart", () => {
    if (!st.can_restart || !st.latest) return problem("no_update", "No update", "Nothing to restart.");
    st = { ...st, current: st.latest.version, latest: null, can_restart: false, state: "idle", message: "" };
    return HttpResponse.json(st);
  }),
  http.post("/api/v1/updates/retry", () => {
    if (!st.rolled_back) return problem("no_update", "No updates", "No rolled back update to try again.");
    st = { ...st, rolled_back: null };
    return HttpResponse.json(st);
  }),
];
