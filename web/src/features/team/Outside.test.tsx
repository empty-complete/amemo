// «Чужие Pass Card: N» (net-13): an administrator sees the count and the switch; the switch says PUT {brought}.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { ME, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { TeamSection } from "./TeamSection";

test("an administrator sees «Чужие Pass Card: N» and turns them off", async () => {
  const user = userEvent.setup();
  let state = { brought: true, count: 1240 };
  let asked: unknown = null;
  server.use(
    http.get("*/api/v1/crystals/:id/team/people", () => HttpResponse.json(state)),
    http.put("*/api/v1/crystals/:id/team/people", async ({ request }) => {
      asked = await request.json();
      state = { ...state, brought: false };
      return HttpResponse.json(state);
    }),
  );
  await renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="admin" me={ME} />);
  const sw = await screen.findByRole("switch", { name: /^Чужие Pass Card: 1\s?240$/ });
  expect(sw).toBeChecked();
  await user.click(sw);
  await waitFor(() => expect(asked).toEqual({ brought: false }));
  await waitFor(() => expect(sw).not.toBeChecked());
});
