import { waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DeliverDrafts } from "./DeliverDrafts";

test("a page asks once to deliver what the device holds and reads everything anew after it", async () => {
  let asked = 0;
  let sessions = 0;
  server.use(
    http.get("*/api/v1/session", () => {
      sessions += 1;
      return HttpResponse.json({ ...session, local: true });
    }),
    http.post("*/api/v1/drafts/deliver", () => {
      asked += 1;
      return HttpResponse.json({ delivered: ["a".repeat(32)], held: {}, failed: {} });
    }),
  );
  await renderWithApp(
    <>
      <DeliverDrafts />
      <DeliverDrafts />
    </>,
  );
  await waitFor(() => expect(asked).toBe(1));
  await waitFor(() => expect(sessions).toBeGreaterThan(1));
  expect(asked).toBe(1);
});
