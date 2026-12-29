// «Чужие Pass Card» (net-13): an administrator sees the number and the switch; it says PUT {brought}.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { ME, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { TeamSection } from "./TeamSection";

test("an administrator sees the number of «Чужие Pass Card» as a value and turns them off", async () => {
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
  const sw = await screen.findByRole("switch", { name: "Чужие Pass Card" });
  expect(sw).toBeChecked();
  expect(screen.getByText(/^1\s?240$/)).toBeVisible();
  await user.click(sw);
  await waitFor(() => expect(asked).toEqual({ brought: false }));
  await waitFor(() => expect(sw).not.toBeChecked());
});
