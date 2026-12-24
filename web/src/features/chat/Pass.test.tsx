// The chat pass line during the verify stage: what Catalyst does and how far it is.
import { screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import synthetic from "../maintenance/synthetic.json";
import "./i18n/load";
import { PassStatus } from "./Pass";

test("a running verifier run says Catalyst checks records against sources, with the stage progress", async () => {
  const running = structuredClone(synthetic.running);
  running.runs = running.runs.map((r, i) => ({
    ...r,
    state: i === 0 ? "running" : "done",
    role: "verifier",
  }));
  server.use(
    http.get("/api/v1/maintenance", () => HttpResponse.json(running)),
    http.get("/api/v1/maintenance/progress", () =>
      HttpResponse.json({
        running: true,
        run: {
          id: running.runs[0]?.id,
          role: "verifier",
          started_at: "2026-12-15T09:00:00Z",
        },
        phase: "verifying",
        total: 25,
        seen: 7,
        recent: [],
        events: [],
        proposed: { links: 0, groups: 0, other: 0, verdicts: 0 },
        last: null,
      }),
    ),
  );
  await renderWithApp(<PassStatus />, "/");
  const line = await screen.findByRole("status");
  await waitFor(() => expect(line).toHaveTextContent("7 из 25"));
  expect(line).toHaveTextContent("Каталист сверяет записи с источниками");
  expect(line).not.toHaveTextContent("ищет связи");
});
