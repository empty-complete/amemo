import { waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { newQuickDraft, storeQuickDraft } from "../write/quickDrafts";
import { DeliverDrafts } from "./DeliverDrafts";

afterEach(() => localStorage.clear());

test("a page asks once to deliver what the device holds, except what its browser still has", async () => {
  // no answer came for the thought: the field offers «Повторить» and sends it with its links
  const here = { ...newQuickDraft(null, "ru"), text: "Про [[Мачта]]", delivery: "unconfirmed" as const };
  storeQuickDraft(here);
  // the public copy is in the base already: only its private original stays here
  storeQuickDraft({ ...newQuickDraft(null, "ru"), text: "<private>x</private>", delivery: "published" });
  const skipped: unknown[] = [];
  let asked = 0;
  let sessions = 0;
  server.use(
    http.get("*/api/v1/session", () => {
      sessions += 1;
      return HttpResponse.json({ ...session, local: true });
    }),
    http.post("*/api/v1/drafts/deliver", async ({ request }) => {
      asked += 1;
      skipped.push(await request.json());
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
  expect(skipped).toEqual([{ skip: [here.id] }]);
});
