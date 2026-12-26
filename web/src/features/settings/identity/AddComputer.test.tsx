// «Добавить компьютер» (net-10): no button without a cloud crystal; the link is shown with «Скопировать», a row per
// crystal, «нет связи» for the one without a connection.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../../mocks/node";
import { connectTeam } from "../../../mocks/team";
import { renderWithApp } from "../../../test/render";
import { AddComputer } from "./AddComputer";
import ru from "./i18n/ru.json";

const I = ru.identity;

test("no cloud crystal — no «Добавить компьютер»", async () => {
  await renderWithApp(<AddComputer />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("button", { name: I.add })).not.toBeInTheDocument();
});

test("«Добавить компьютер» shows the link, «Скопировать» and a row per crystal", async () => {
  let asked = 0;
  server.use(
    http.post("/api/v1/identity/computers/link", () => {
      asked += 1;
      return HttpResponse.json({
        link: "amemo-add:eyJ2IjoxfQ",
        expires_at: "2026-12-27T10:00:00Z",
        crystals: [
          { crystal: "c1", name: "Лаборатория", state: "ready" },
          { crystal: "c2", name: "Кухня", state: "unreachable" },
        ],
      });
    }),
  );
  connectTeam();
  await renderWithApp(<AddComputer />);
  await userEvent.click(await screen.findByRole("button", { name: I.add }));
  expect(await screen.findByDisplayValue("amemo-add:eyJ2IjoxfQ")).toBeInTheDocument();
  expect(asked).toBe(1);
  expect(screen.getByText(I.link_line)).toBeInTheDocument();
  expect(screen.getByText("Лаборатория")).toBeInTheDocument();
  expect(screen.getByText("Кухня: нет связи")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: I.copy })).toBeEnabled();
});
