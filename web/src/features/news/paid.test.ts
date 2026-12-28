import { QueryClient } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import { needsMock } from "../../mocks/needs";
import { server } from "../../mocks/node";
import { decide } from "./actions";
import { type Need, outcome, values } from "./kinds";
import { Visit } from "./state";
import "./i18n/load";

function paid() {
  needsMock.show("paid");
  const row = needsMock.rows[0] as Need;
  const visit = new Visit();
  const client = new QueryClient();
  const act = (action: "right" | "left" | "undo") =>
    decide(client, visit, row, action, new AbortController().signal);
  return { act, row, visit, id: values(row, "paid").id };
}

test.each(["running", "completed", "finishing"])("stop reads the current job (%s)", async (mode) => {
  const { act, row, visit, id } = paid();
  let state = mode === "completed" ? "completed" : "running";
  let version = 7;
  const sent: number[] = [];
  server.use(
    http.get("*/api/v1/catalyst/jobs/:id", () =>
      HttpResponse.json({ id, state, version, steps: [], proposal: null }),
    ),
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ request }) => {
      const body = (await request.json()) as { action: string; expected_version: number };
      sent.push(body.expected_version);
      if (body.action === "confirm") return HttpResponse.json({ id, state: "queued", version: 5 });
      if (version === 7) {
        version = 9;
        return problem(409, "state_conflict");
      }
      if (mode === "finishing") {
        version = 10;
        state = "completed";
        return problem(409, "state_conflict");
      }
      return HttpResponse.json({ id, state: "cancelled", version: 10 });
    }),
  );
  await act("right");
  await act("undo");
  expect(sent).toEqual(mode === "completed" ? [4] : [4, 7, 9]);
  expect(visit.answers[row.key]).toEqual({ action: state === "running" ? "stopped" : "finished" });
});

test("waiting for a subscription shows the next try in local time", async () => {
  const { act, row, visit, id } = paid();
  const proposal = {
    id: values(row, "paid").proposal,
    step: "dialectician",
    switch: "provider_limit",
    clients: ["codex-api"],
    cost: 28,
    waiting: "subscription",
    retry: new Date(2026, 11, 28, 18, 40).getTime() / 1000,
  };
  const receipt = { id, state: "waiting_budget", version: 5 };
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", () => HttpResponse.json(receipt)),
    http.get("*/api/v1/catalyst/jobs/:id", () => HttpResponse.json({ ...receipt, steps: [], proposal })),
  );
  await act("left");
  expect(outcome(row, "left", i18n.t, "ru", visit.answers[row.key]?.until)).toBe("Ждёт до 18:40");
});
