// read-5 pages-1: «Ещё документ» under a file names that file, so a card of two files binds the range rightly.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../../api/schema";
import objects from "../../../mocks/fixtures/objects-b.json";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import ru from "../i18n/ru.json";
import { Parts } from "./Parts";

const base = (
  Array.isArray(objects) ? objects[0] : Object.values(objects)[0]
) as components["schemas"]["ObjectView"];
const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c1";

test("«Ещё документ» sends the file of its block", async () => {
  const sent: unknown[] = [];
  server.use(
    http.post(`/api/v1/documents/${CARD}/parts`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ card: CARD });
    }),
  );
  const o = { ...base, cards: [{ id: `atm:${CARD}`, label: "proc", part: null, short: "proc" }] };
  await renderWithApp(<Parts o={o} />);
  await userEvent.click(await screen.findByRole("button", { name: ru.docs.file.do.another_document }));
  await userEvent.type(screen.getByLabelText(ru.docs.parts.pages), "3-5");
  await userEvent.click(screen.getByRole("button", { name: ru.docs.do.create }));
  await waitFor(() => expect(sent).toEqual([{ pages: "3-5", object: base.id }]));
});
